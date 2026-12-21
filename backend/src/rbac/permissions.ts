import type { Role } from '@aiops/shared';

/**
 * Route-level permissions (coarse). Action-level authorization (can role X
 * approve action Y) is evaluated separately via action_policies — see
 * policies/service.ts. Keep these two concerns distinct (docs/ARCHITECTURE.md §7.1).
 */
export type Permission =
  | 'servers:read'
  | 'servers:write'
  | 'investigations:read'
  | 'investigations:write'
  | 'incidents:read'
  | 'incidents:write'
  | 'actions:read'
  | 'actions:approve'
  | 'policies:read'
  | 'policies:write'
  | 'audit:read'
  | 'members:read'
  | 'members:write';

const ALL: Permission[] = [
  'servers:read', 'servers:write',
  'investigations:read', 'investigations:write',
  'incidents:read', 'incidents:write',
  'actions:read', 'actions:approve',
  'policies:read', 'policies:write',
  'audit:read',
  'members:read', 'members:write',
];

const ENGINEER: Permission[] = [
  'servers:read', 'servers:write',
  'investigations:read', 'investigations:write',
  'incidents:read', 'incidents:write',
  'actions:read', 'actions:approve',
  'policies:read',
  'audit:read',
  'members:read',
];

const VIEWER: Permission[] = [
  'servers:read',
  'investigations:read',
  'incidents:read',
  'actions:read',
  'policies:read',
  'audit:read',
  'members:read',
];

const MATRIX: Record<Role, Permission[]> = {
  owner: ALL,
  admin: ALL,
  engineer: ENGINEER,
  viewer: VIEWER,
};

export function can(role: Role, perm: Permission): boolean {
  return MATRIX[role]?.includes(perm) ?? false;
}
