import { OWNER_ACTIONS, OWNER_ROLES, type OwnerAction, type OwnerRole } from '@trackify/domain';
import { describe, expect, it } from 'vitest';
import { requireOwnerAction, roleForbiddenMessage } from '../src/roles';

const allowed: Record<OwnerRole, readonly OwnerAction[]> = {
  'owner-super': ['read', 'write-organisations', 'manage-owners'],
  'owner-sales': ['read', 'write-organisations'],
  'owner-support': ['read'],
};

describe('owner role guard', () => {
  for (const role of OWNER_ROLES)
    for (const action of OWNER_ACTIONS) {
      const ok = allowed[role].includes(action);
      it(`${ok ? 'lets' : 'stops'} ${role} ${ok ? 'do' : 'from'} ${action}`, () => {
        const result = requireOwnerAction({ role }, action);
        if (ok) expect(result).toBeUndefined();
        else {
          expect(result?.statusCode).toBe(403);
          expect(result?.headers['cache-control']).toBe('no-store');
          expect(JSON.parse(result!.body)).toEqual({ message: roleForbiddenMessage });
        }
      });
    }

  it('refuses a role it does not know', () => {
    expect(requireOwnerAction({ role: 'admin' as OwnerRole }, 'read')?.statusCode).toBe(403);
  });
});
