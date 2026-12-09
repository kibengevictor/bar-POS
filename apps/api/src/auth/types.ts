import type { UserRole } from '@barpos/shared';

export interface AuthUser {
  id: string;
  businessId: string;
  name: string;
  username: string;
  role: UserRole;
  maxDiscountBp: number;
}

export interface AuthContext {
  sessionId: string;
  user: AuthUser;
}

export interface SessionUser {
  id: string;
  business_id: string;
  name: string;
  username: string;
  role: UserRole;
  max_discount_bp: number;
}

export function toSessionUser(user: AuthUser): SessionUser {
  return {
    id: user.id,
    business_id: user.businessId,
    name: user.name,
    username: user.username,
    role: user.role,
    max_discount_bp: user.maxDiscountBp,
  };
}
