import { describe, expect, it } from 'vitest';
import {
  canOwnerPerform,
  isOwnerActive,
  isOwnerRole,
  isOwnerStatus,
  OWNER_ACTIONS,
  OWNER_ROLES,
  type OwnerAction,
  type OwnerRole,
} from '../src/index';

describe('owner roles', () => {
  it('knows exactly the three owner roles and two statuses', () => {
    expect(OWNER_ROLES).toEqual(['owner-super', 'owner-sales', 'owner-support']);
    for (const role of OWNER_ROLES) expect(isOwnerRole(role)).toBe(true);
    for (const value of ['admin', 'owner', 'OWNER-SUPER', '', undefined, 1])
      expect(isOwnerRole(value)).toBe(false);
    expect(isOwnerStatus('active')).toBe(true);
    expect(isOwnerStatus('disabled')).toBe(true);
    expect(isOwnerStatus('deleted')).toBe(false);
  });

  it('lets only plainly active owners in', () => {
    expect(isOwnerActive({ status: 'active' })).toBe(true);
    expect(isOwnerActive({ status: 'disabled' })).toBe(false);
    expect(isOwnerActive(undefined)).toBe(false);
    expect(isOwnerActive({ status: 'unknown' as never })).toBe(false);
  });

  const matrix: Record<OwnerRole, Record<OwnerAction, boolean>> = {
    'owner-super': { read: true, 'write-organisations': true, 'manage-owners': true },
    'owner-sales': { read: true, 'write-organisations': true, 'manage-owners': false },
    'owner-support': { read: true, 'write-organisations': false, 'manage-owners': false },
  };
  for (const role of OWNER_ROLES)
    for (const action of OWNER_ACTIONS)
      it(`${role} ${matrix[role][action] ? 'can' : 'cannot'} ${action}`, () => {
        expect(canOwnerPerform(role, action)).toBe(matrix[role][action]);
      });

  it('refuses unknown roles everything', () => {
    for (const action of OWNER_ACTIONS) {
      expect(canOwnerPerform('admin', action)).toBe(false);
      expect(canOwnerPerform(undefined, action)).toBe(false);
    }
  });
});
