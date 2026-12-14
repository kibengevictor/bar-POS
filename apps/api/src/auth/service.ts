import type { LoginInput, PinLoginInput, UserRole } from '@barpos/shared';
import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';
import type { Config } from '../config.js';
import type { Database } from '../db/schema.js';
import { AppError } from '../errors.js';
import { writeAudit } from '../audit.js';
import { hashSecret, verifySecret } from './passwords.js';
import { hashToken, mintToken } from './tokens.js';
import { hasPermission } from './permissions.js';
import { toSessionUser, type AuthContext, type AuthUser, type SessionUser } from './types.js';

const PIN_LOCKOUT_INTERVAL = sql`now() + interval '15 minutes'`;

export interface LoginResult {
  token: string;
  token_type: 'Bearer';
  expires_at: string;
  user: SessionUser;
}

interface UserRow {
  id: string;
  business_id: string;
  name: string;
  username: string;
  password_hash: string;
  pin_hash: string | null;
  role: UserRole;
  max_discount_bp: number;
  active: boolean;
  failed_pin_attempts: number;
  pin_locked_until: Date | null;
}

interface LoginMeta {
  device?: string | undefined;
}

async function findUserByUsername(
  db: Kysely<Database>,
  username: string,
  businessId: string | undefined,
): Promise<UserRow | null> {
  let query = db.selectFrom('users').selectAll().where('username', '=', username);
  if (businessId !== undefined) {
    query = query.where('business_id', '=', businessId);
  }

  const users = await query.execute();
  return users.length === 1 ? (users[0] as UserRow) : null;
}

function toAuthUser(user: UserRow): AuthUser {
  return {
    id: user.id,
    businessId: user.business_id,
    name: user.name,
    username: user.username,
    role: user.role,
    maxDiscountBp: user.max_discount_bp,
  };
}

async function issueSession(
  trx: Transaction<Database>,
  config: Config,
  user: UserRow,
  method: 'password' | 'pin',
  meta: LoginMeta,
): Promise<LoginResult> {
  const { token, tokenHash } = mintToken(config.sessionSecret);
  const expiresAt = new Date(Date.now() + config.tokenTtlMinutes * 60_000);
  const now = new Date();

  await trx
    .insertInto('auth_sessions')
    .values({
      business_id: user.business_id,
      user_id: user.id,
      token_hash: tokenHash,
      device: meta.device ?? null,
      expires_at: expiresAt,
    })
    .execute();

  await trx
    .updateTable('users')
    .set({
      last_login_at: now,
      failed_pin_attempts: 0,
      pin_locked_until: null,
    })
    .where('id', '=', user.id)
    .where('business_id', '=', user.business_id)
    .execute();

  await writeAudit(trx, {
    businessId: user.business_id,
    actorId: user.id,
    action: method === 'pin' ? 'auth.pin_login' : 'auth.login',
    entityType: 'user',
    entityId: user.id,
    after: { method, role: user.role },
    device: meta.device ?? null,
  });

  return {
    token,
    token_type: 'Bearer',
    expires_at: expiresAt.toISOString(),
    user: toSessionUser(toAuthUser(user)),
  };
}

async function auditLoginFailure(
  db: Kysely<Database>,
  user: UserRow | null,
  action: string,
  meta: LoginMeta,
): Promise<void> {
  if (user === null) {
    return;
  }

  await writeAudit(db, {
    businessId: user.business_id,
    actorId: null,
    action,
    entityType: 'user',
    entityId: user.id,
    device: meta.device ?? null,
  });
}

export async function loginWithPassword(
  db: Kysely<Database>,
  config: Config,
  input: LoginInput,
  meta: LoginMeta = {},
): Promise<LoginResult> {
  const user = await findUserByUsername(db, input.username, input.business_id);
  const valid = await verifySecret(user?.password_hash ?? null, input.password);

  if (user === null || !valid || !user.active) {
    await auditLoginFailure(db, user, 'auth.login_failed', meta);
    throw new AppError('INVALID_CREDENTIALS');
  }

  return db.transaction().execute((trx) => issueSession(trx, config, user, 'password', meta));
}

export async function loginWithPin(
  db: Kysely<Database>,
  config: Config,
  input: PinLoginInput,
  meta: LoginMeta = {},
): Promise<LoginResult> {
  const user = await findUserByUsername(db, input.username, input.business_id);
  if (user === null || user.pin_hash === null) {
    await verifySecret(null, input.pin);
    throw new AppError('INVALID_CREDENTIALS');
  }

  const now = new Date();
  if (user.pin_locked_until !== null) {
    if (user.pin_locked_until > now) {
      throw new AppError('PIN_LOCKED');
    }

    await db
      .updateTable('users')
      .set({ failed_pin_attempts: 0, pin_locked_until: null })
      .where('id', '=', user.id)
      .where('business_id', '=', user.business_id)
      .execute();
    user.failed_pin_attempts = 0;
    user.pin_locked_until = null;
  }

  const valid = await verifySecret(user.pin_hash, input.pin);
  if (!valid) {
    const updated = await db
      .updateTable('users')
      .set({
        failed_pin_attempts: sql<number>`failed_pin_attempts + 1`,
        pin_locked_until: sql<Date | null>`
          CASE
            WHEN failed_pin_attempts + 1 >= ${config.pinMaxAttempts} THEN ${PIN_LOCKOUT_INTERVAL}
            ELSE pin_locked_until
          END
        `,
      })
      .where('id', '=', user.id)
      .where('business_id', '=', user.business_id)
      .returning(['pin_locked_until'])
      .executeTakeFirst();

    const lockedUntil = updated?.pin_locked_until;
    const locked = lockedUntil !== null && lockedUntil !== undefined && lockedUntil > new Date();
    await auditLoginFailure(db, user, locked ? 'auth.pin_locked' : 'auth.pin_failed', meta);
    throw new AppError(locked ? 'PIN_LOCKED' : 'INVALID_CREDENTIALS');
  }

  if (!user.active) {
    await auditLoginFailure(db, user, 'auth.login_failed', meta);
    throw new AppError('INVALID_CREDENTIALS');
  }

  return db.transaction().execute((trx) => issueSession(trx, config, user, 'pin', meta));
}

export async function approveWithPin(
  db: Kysely<Database>,
  config: Config,
  businessId: string,
  username: string,
  pin: string,
  meta: LoginMeta = {},
): Promise<AuthUser> {
  const user = await findUserByUsername(db, username, businessId);
  if (user === null || user.pin_hash === null) {
    await verifySecret(null, pin);
    throw new AppError('APPROVAL_FAILED');
  }

  const now = new Date();
  if (user.pin_locked_until !== null) {
    if (user.pin_locked_until > now) {
      throw new AppError('PIN_LOCKED');
    }

    await db
      .updateTable('users')
      .set({ failed_pin_attempts: 0, pin_locked_until: null })
      .where('id', '=', user.id)
      .where('business_id', '=', user.business_id)
      .execute();
    user.failed_pin_attempts = 0;
    user.pin_locked_until = null;
  }

  const valid = await verifySecret(user.pin_hash, pin);
  if (!valid) {
    const updated = await db
      .updateTable('users')
      .set({
        failed_pin_attempts: sql<number>`failed_pin_attempts + 1`,
        pin_locked_until: sql<Date | null>`
          CASE
            WHEN failed_pin_attempts + 1 >= ${config.pinMaxAttempts} THEN ${PIN_LOCKOUT_INTERVAL}
            ELSE pin_locked_until
          END
        `,
      })
      .where('id', '=', user.id)
      .where('business_id', '=', user.business_id)
      .returning(['pin_locked_until'])
      .executeTakeFirst();

    const lockedUntil = updated?.pin_locked_until;
    const locked = lockedUntil !== null && lockedUntil !== undefined && lockedUntil > new Date();
    await auditLoginFailure(
      db,
      user,
      locked ? 'auth.approval_locked' : 'auth.approval_failed',
      meta,
    );
    throw new AppError(locked ? 'PIN_LOCKED' : 'APPROVAL_FAILED');
  }

  if (!user.active || !hasPermission(user.role, 'orders:void:approve')) {
    await auditLoginFailure(db, user, 'auth.approval_failed', meta);
    throw new AppError('APPROVAL_FAILED');
  }

  await db
    .updateTable('users')
    .set({ failed_pin_attempts: 0, pin_locked_until: null })
    .where('id', '=', user.id)
    .where('business_id', '=', user.business_id)
    .execute();

  await writeAudit(db, {
    businessId: user.business_id,
    actorId: user.id,
    action: 'auth.approval',
    entityType: 'user',
    entityId: user.id,
    after: { permission: 'orders:void:approve' },
    device: meta.device ?? null,
  });

  return toAuthUser(user);
}

export async function authenticateToken(
  db: Kysely<Database>,
  config: Config,
  token: string,
): Promise<AuthContext | null> {
  const tokenHash = hashToken(token, config.sessionSecret);
  const row = await db
    .selectFrom('auth_sessions')
    .innerJoin('users', (join) =>
      join
        .onRef('users.id', '=', 'auth_sessions.user_id')
        .onRef('users.business_id', '=', 'auth_sessions.business_id'),
    )
    .select([
      'auth_sessions.id as session_id',
      'users.id as user_id',
      'users.business_id',
      'users.name',
      'users.username',
      'users.role',
      'users.max_discount_bp',
    ])
    .where('auth_sessions.token_hash', '=', tokenHash)
    .where('auth_sessions.revoked_at', 'is', null)
    .where('auth_sessions.expires_at', '>', new Date())
    .where('users.active', '=', true)
    .executeTakeFirst();

  if (row === undefined) {
    return null;
  }

  return {
    sessionId: row.session_id,
    user: {
      id: row.user_id,
      businessId: row.business_id,
      name: row.name,
      username: row.username,
      role: row.role,
      maxDiscountBp: row.max_discount_bp,
    },
  };
}

export async function logout(
  db: Kysely<Database>,
  auth: AuthContext,
  device?: string | undefined,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('auth_sessions')
      .set({ revoked_at: new Date() })
      .where('id', '=', auth.sessionId)
      .where('revoked_at', 'is', null)
      .execute();

    await writeAudit(trx, {
      businessId: auth.user.businessId,
      actorId: auth.user.id,
      action: 'auth.logout',
      entityType: 'user',
      entityId: auth.user.id,
      device: device ?? null,
    });
  });
}

export async function revokeUserSessions(
  trx: Transaction<Database>,
  businessId: string,
  userId: string,
): Promise<void> {
  await trx
    .updateTable('auth_sessions')
    .set({ revoked_at: new Date() })
    .where('business_id', '=', businessId)
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .execute();
}

export async function hashUserSecret(secret: string): Promise<string> {
  return hashSecret(secret);
}
