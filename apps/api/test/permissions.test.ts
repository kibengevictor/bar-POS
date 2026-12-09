import type { UserRole } from '@barpos/shared';
import { describe, expect, it } from 'vitest';
import { hasPermission, PERMISSIONS, type Permission } from '../src/auth/permissions.js';

const MANAGER_ALLOWED: readonly Permission[] = [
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

const CASHIER_ALLOWED: readonly Permission[] = [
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

describe('role permission matrix', () => {
  it('gives the owner every permission', () => {
    for (const permission of PERMISSIONS) {
      expect(hasPermission('owner', permission)).toBe(true);
    }
  });

  it('lets managers run operations but not manage users', () => {
    expect(hasPermission('manager', 'users:manage')).toBe(false);
    for (const permission of MANAGER_ALLOWED) {
      expect(hasPermission('manager', permission)).toBe(true);
    }
  });

  it('limits cashiers to selling and their own session', () => {
    for (const permission of CASHIER_ALLOWED) {
      expect(hasPermission('cashier', permission)).toBe(true);
    }

    const denied: readonly Permission[] = [
      'users:manage',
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
    for (const permission of denied) {
      expect(hasPermission('cashier', permission)).toBe(false);
    }
  });

  it('inherits permissions upwards', () => {
    const roles: readonly UserRole[] = ['cashier', 'manager', 'owner'];
    for (let index = 1; index < roles.length; index += 1) {
      const lower = roles[index - 1]!;
      const higher = roles[index]!;
      for (const permission of PERMISSIONS) {
        if (hasPermission(lower, permission)) {
          expect(hasPermission(higher, permission)).toBe(true);
        }
      }
    }
  });
});
