import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { OwnerRecord, OwnerRole } from '@trackify/domain';
import { describe, expect, it, vi } from 'vitest';

process.env.CORE_TABLE = 'core';
const { createOwnerApiHandler, ownerRoutes } = await import('../src/handler');
const { InputError, response } = await import('../src/http');

const SUB = 'owner-sub-1';

/** `sub: null` leaves the claim out, as a token without a subject would. */
function event(routeKey: string, sub: string | null = SUB) {
  const [method] = routeKey.split(' ');
  return {
    routeKey,
    rawPath: routeKey.split(' ')[1],
    headers: {},
    requestContext: {
      http: { method },
      authorizer: { jwt: { claims: sub === null ? {} : { sub }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

function owner(changes: Partial<OwnerRecord> = {}): OwnerRecord {
  return {
    subject: SUB,
    email: 'owner@example.com',
    role: 'owner-super',
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
    ...changes,
  };
}

/** A mutable fake of the Core table, so tests can change an owner between calls. */
function directory(initial?: OwnerRecord) {
  let record = initial;
  const get = vi.fn((subject: string) =>
    Promise.resolve(record?.subject === subject ? record : undefined),
  );
  return {
    owners: { get },
    get,
    set: (next: OwnerRecord | undefined) => {
      record = next;
    },
  };
}

const body = (result: { body: string }) => JSON.parse(result.body) as unknown;

/** A write route wired the same way #6's real ones will be; it exists only in these tests. */
const write = vi.fn(() => response(201, { created: true }));
const withWriteRoute = {
  ...ownerRoutes,
  'POST /owner/organisations': { action: 'write-organisations' as const, handle: write },
};

describe('GET /owner/me', () => {
  it("returns an active owner's email and role, never cached", async () => {
    const result = await createOwnerApiHandler(directory(owner()).owners)(event('GET /owner/me'));
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(body(result)).toEqual({ email: 'owner@example.com', role: 'owner-super' });
  });

  it('answers every role, since reading is allowed to all', async () => {
    for (const role of ['owner-sales', 'owner-support'] as OwnerRole[]) {
      const result = await createOwnerApiHandler(directory(owner({ role })).owners)(
        event('GET /owner/me'),
      );
      expect(body(result)).toEqual({ email: 'owner@example.com', role });
    }
  });
});

describe('owner checks', () => {
  it('needs a subject claim (401) before reading anything', async () => {
    const fake = directory(owner());
    const result = await createOwnerApiHandler(fake.owners)(event('GET /owner/me', null));
    expect(result.statusCode).toBe(401);
    expect(fake.get).not.toHaveBeenCalled();
  });

  it('refuses an unknown or disabled owner with the same 403', async () => {
    const unknown = await createOwnerApiHandler(directory().owners)(event('GET /owner/me'));
    const disabled = await createOwnerApiHandler(directory(owner({ status: 'disabled' })).owners)(
      event('GET /owner/me'),
    );
    expect(unknown.statusCode).toBe(403);
    expect(disabled.statusCode).toBe(403);
    expect(body(disabled)).toEqual(body(unknown));
  });

  it('reads the owner on every request, so changes apply on the very next call', async () => {
    const fake = directory(owner({ role: 'owner-sales' }));
    const handler = createOwnerApiHandler(fake.owners, withWriteRoute);
    expect((await handler(event('POST /owner/organisations'))).statusCode).toBe(201);

    fake.set(owner({ role: 'owner-support' }));
    expect((await handler(event('POST /owner/organisations'))).statusCode).toBe(403);
    expect(body(await handler(event('GET /owner/me')))).toMatchObject({ role: 'owner-support' });

    fake.set(owner({ status: 'disabled' }));
    expect((await handler(event('GET /owner/me'))).statusCode).toBe(403);
    expect(fake.get).toHaveBeenCalledTimes(4);
  });

  it('stops owner-support at a write route before the route runs', async () => {
    write.mockClear();
    const result = await createOwnerApiHandler(
      directory(owner({ role: 'owner-support' })).owners,
      withWriteRoute,
    )(event('POST /owner/organisations'));
    expect(result.statusCode).toBe(403);
    expect(write).not.toHaveBeenCalled();
  });

  it('has no write routes in production yet', async () => {
    const result = await createOwnerApiHandler(directory(owner()).owners)(
      event('POST /owner/organisations'),
    );
    expect(result.statusCode).toBe(404);
    expect(Object.keys(ownerRoutes)).toEqual(['GET /owner/me']);
  });

  it('turns input errors into 400 and lets other faults through', async () => {
    const routes = {
      'POST /owner/bad-input': {
        action: 'read' as const,
        handle: () => {
          throw new InputError('name is invalid');
        },
      },
      'POST /owner/broken': {
        action: 'read' as const,
        handle: () => {
          throw new Error('boom');
        },
      },
    };
    const handler = createOwnerApiHandler(directory(owner()).owners, routes);
    const bad = await handler(event('POST /owner/bad-input'));
    expect(bad.statusCode).toBe(400);
    expect(body(bad)).toEqual({ message: 'name is invalid' });
    await expect(handler(event('POST /owner/broken'))).rejects.toThrow('boom');
  });

  it('does not treat object built-ins as routes', async () => {
    const result = await createOwnerApiHandler(directory(owner()).owners)(event('constructor'));
    expect(result.statusCode).toBe(404);
  });
});
