import { canOwnerPerform, type OwnerAction, type OwnerRecord } from '@trackify/domain';
import { response, type JsonResponse } from './http';

export const roleForbiddenMessage = 'your owner role does not allow this';

/**
 * A 403 response when the owner's role does not allow the action, otherwise undefined. The role
 * comes from the owner record read on this request, not from the token's groups, so a role change
 * applies on the very next call. The console only hides buttons; this is the real gate.
 */
export function requireOwnerAction(
  owner: Pick<OwnerRecord, 'role'>,
  action: OwnerAction,
): JsonResponse | undefined {
  return canOwnerPerform(owner.role, action)
    ? undefined
    : response(403, { message: roleForbiddenMessage });
}
