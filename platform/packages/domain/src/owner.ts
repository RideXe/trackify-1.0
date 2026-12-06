/**
 * Platform owners: the Trackify team, who manage every customer organisation from the owner
 * console. They sign in through their own Cognito pool and never hold a customer membership. Their
 * role and status live in the owner record (Core table, `pk PLATFORM`, `sk OWNER#<sub>`), read on
 * every request, so a role change or disablement applies at once. See
 * docs/owner-console-plan.md, section 3.
 *
 * No zod import here: the owner console may import this file directly.
 */

export const OWNER_ROLES = ['owner-super', 'owner-sales', 'owner-support'] as const;
export type OwnerRole = (typeof OWNER_ROLES)[number];

export const OWNER_STATUSES = ['active', 'disabled'] as const;
export type OwnerStatus = (typeof OWNER_STATUSES)[number];

/**
 * What an owner can do, in broad groups. Routes name the action they need rather than a list of
 * roles, so a new role only means a new row in `ownerPermissions`.
 */
export const OWNER_ACTIONS = ['read', 'write-organisations', 'manage-owners'] as const;
export type OwnerAction = (typeof OWNER_ACTIONS)[number];

export interface OwnerRecord {
  /** The owner's Cognito `sub` in the owner pool. */
  subject: string;
  email: string;
  role: OwnerRole;
  status: OwnerStatus;
  createdAt: number;
  updatedAt: number;
  /** Email of the owner (or tool) that created this one; missing for records written by hand. */
  createdBy?: string;
}

/**
 * - `owner-super`: everything, including adding, changing and disabling other owners.
 * - `owner-sales`: view everything, create organisations, change plans and limits.
 * - `owner-support`: view everything, change nothing.
 */
export const ownerPermissions: Record<OwnerRole, readonly OwnerAction[]> = {
  'owner-super': ['read', 'write-organisations', 'manage-owners'],
  'owner-sales': ['read', 'write-organisations'],
  'owner-support': ['read'],
};

export function isOwnerRole(value: unknown): value is OwnerRole {
  return typeof value === 'string' && (OWNER_ROLES as readonly string[]).includes(value);
}

export function isOwnerStatus(value: unknown): value is OwnerStatus {
  return typeof value === 'string' && (OWNER_STATUSES as readonly string[]).includes(value);
}

/** Missing or unknown status counts as disabled: an owner is let in only when plainly active. */
export function isOwnerActive(owner: Pick<OwnerRecord, 'status'> | undefined): boolean {
  return owner?.status === 'active';
}

/** Unknown roles and actions are refused, so a typo can never widen access. */
export function canOwnerPerform(role: unknown, action: OwnerAction): boolean {
  return isOwnerRole(role) && ownerPermissions[role].includes(action);
}
