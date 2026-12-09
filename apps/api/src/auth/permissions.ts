import type { UserRole } from '@barpos/shared';

export const PERMISSIONS = [
  'users:manage',
  'business:settings',
  'catalog:manage',
  'catalog:import',
  'session:open',
  'session:close:own',
  'session:close:any',
  'session:report:own',
  'session:report:any',
  'orders:create',
  'orders:read',
  'orders:cancel',
  'orders:move',
  'orders:void:request',
  'orders:void:approve',
  'refund:create',
  'payments:create',
  'discount:apply',
  'cash:move',
  'stock:manage',
  'reports:view',
  'audit:view',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const CASHIER_PERMISSIONS: readonly Permission[] = [
  'session:open',
  'session:close:own',
  'session:report:own',
  'orders:create',
  'orders:read',
  'orders:cancel',
  'orders:void:request',
  'payments:create',
  'discount:apply',
  'cash:move',
];

const MANAGER_PERMISSIONS: readonly Permission[] = [
  ...CASHIER_PERMISSIONS,
  'business:settings',
  'catalog:manage',
  'catalog:import',
  'session:close:any',
  'session:report:any',
  'orders:move',
  'orders:void:approve',
  'refund:create',
  'stock:manage',
  'reports:view',
  'audit:view',
];

const OWNER_PERMISSIONS: readonly Permission[] = [...MANAGER_PERMISSIONS, 'users:manage'];

const ROLE_PERMISSIONS: Readonly<Record<UserRole, ReadonlySet<Permission>>> = {
  cashier: new Set(CASHIER_PERMISSIONS),
  manager: new Set(MANAGER_PERMISSIONS),
  owner: new Set(OWNER_PERMISSIONS),
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}
