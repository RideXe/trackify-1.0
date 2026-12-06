import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { createDocumentClient, DynamoOwnerStore } from '@trackify/data';
import { isOwnerActive, type OwnerAction, type OwnerRecord } from '@trackify/domain';
import { InputError, requiredEnv, response, type JsonResponse } from './http';
import { requireOwnerAction } from './roles';

/** Where owner records come from: the Core table in Lambda, a fake in tests. */
export interface OwnerDirectory {
  get(subject: string): Promise<OwnerRecord | undefined>;
}

export interface OwnerRequest {
  event: APIGatewayProxyEventV2WithJWTAuthorizer;
  /** The caller's owner record, read on this request. */
  owner: OwnerRecord;
}

/** One route: the action it needs, checked before `handle` runs. */
export interface OwnerRoute {
  action: OwnerAction;
  handle(request: OwnerRequest): Promise<JsonResponse> | JsonResponse;
}

/**
 * Routes by API Gateway route key (`GET /owner/me`), which keeps path parameters as templates, so
 * later routes such as `GET /owner/organisations/{tenantId}` slot in without a path parser. Each
 * route must also be added to OwnerApi in infra/lib/stacks/owner-stack.ts, behind the authorizer.
 */
export type OwnerRoutes = Record<string, OwnerRoute>;

export const ownerRoutes: OwnerRoutes = {
  // The console uses this to show the right buttons for the role.
  'GET /owner/me': {
    action: 'read',
    handle: ({ owner }) => response(200, { email: owner.email, role: owner.role }),
  },
};

const notOwnerMessage = 'not a platform owner';

/**
 * The owner API. API Gateway has already checked the token against the owner pool (a customer
 * token fails there with 401). Here the owner record is read fresh on every request, never cached:
 * a disabled owner is refused, and a role change applies, on the very next call rather than when
 * their token expires up to an hour later.
 */
export function createOwnerApiHandler(owners: OwnerDirectory, routes: OwnerRoutes = ownerRoutes) {
  return async (event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<JsonResponse> => {
    const subject = event.requestContext.authorizer?.jwt?.claims?.sub;
    if (typeof subject !== 'string' || !subject)
      return response(401, { message: 'sign in required' });

    const owner = await owners.get(subject);
    // Unknown and disabled owners get the same answer, so the API does not reveal which it is.
    if (!owner || !isOwnerActive(owner)) return response(403, { message: notOwnerMessage });

    const route = Object.hasOwn(routes, event.routeKey) ? routes[event.routeKey] : undefined;
    if (!route) return response(404, { message: 'not found' });
    const denied = requireOwnerAction(owner, route.action);
    if (denied) return denied;

    try {
      const result = await route.handle({ event, owner });
      if (event.requestContext.http.method !== 'GET' && result.statusCode < 400) {
        // TODO(#11): record mutating owner actions in the owner audit log
        // (`pk PLATFORM`, `sk OWNERAUDIT#<ulid>`: who, what, which organisation, when).
      }
      return result;
    } catch (error) {
      if (error instanceof InputError) return response(400, { message: error.message });
      throw error;
    }
  };
}

export const handler = createOwnerApiHandler(
  new DynamoOwnerStore(createDocumentClient(), requiredEnv('CORE_TABLE')),
);
