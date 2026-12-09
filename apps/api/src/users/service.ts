import type { CreateUserInput, UpdateUserInput, UserRole } from '@barpos/shared';
import type { Kysely, Updateable } from 'kysely';
import { sql } from 'kysely';
import type { AuthUser } from '../auth/types.js';
import { hashSecret } from '../auth/passwords.js';
import { revokeUserSessions } from '../auth/service.js';
import { writeAudit } from '../audit.js';
import type { Database, UserTable } from '../db/schema.js';
import { AppError } from '../errors.js';

export interface PublicUser {
  id: string;
  business_id: string;
  name: string;
  username: string;
  role: UserRole;
  max_discount_bp: number;
  active: boolean;
  pin_set: boolean;
  created_at: Date;
  last_login_at: Date | null;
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
  created_at: Date;
  last_login_at: Date | null;
}

function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    business_id: user.business_id,
    name: user.name,
    username: user.username,
    role: user.role,
    max_discount_bp: user.max_discount_bp,
    active: user.active,
    pin_set: user.pin_hash !== null,
    created_at: user.created_at,
    last_login_at: user.last_login_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

export async function listUsers(db: Kysely<Database>, businessId: string): Promise<PublicUser[]> {
  const rows = await db
    .selectFrom('users')
    .selectAll()
    .where('business_id', '=', businessId)
    .orderBy('created_at')
    .orderBy('username')
    .execute();

  return rows.map((row) => toPublicUser(row as UserRow));
}

export async function getUser(
  db: Kysely<Database>,
  businessId: string,
  userId: string,
): Promise<PublicUser> {
  const row = await db
    .selectFrom('users')
    .selectAll()
    .where('business_id', '=', businessId)
    .where('id', '=', userId)
    .executeTakeFirst();

  if (row === undefined) {
    throw new AppError('NOT_FOUND');
  }
  return toPublicUser(row as UserRow);
}

export async function createUser(
  db: Kysely<Database>,
  actor: AuthUser,
  input: CreateUserInput,
): Promise<PublicUser> {
  const passwordHash = await hashSecret(input.password);
  const pinHash = input.pin === undefined ? null : await hashSecret(input.pin);

  try {
    return await db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('users')
        .values({
          business_id: actor.businessId,
          name: input.name,
          username: input.username,
          password_hash: passwordHash,
          pin_hash: pinHash,
          role: input.role,
          max_discount_bp: input.max_discount_bp,
          active: input.active,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      const user = toPublicUser(row as UserRow);
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'user.created',
        entityType: 'user',
        entityId: user.id,
        after: user,
      });
      return user;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError('USERNAME_TAKEN');
    }
    throw error;
  }
}

export async function updateUser(
  db: Kysely<Database>,
  actor: AuthUser,
  userId: string,
  input: UpdateUserInput,
): Promise<PublicUser> {
  const passwordHash = input.password === undefined ? undefined : await hashSecret(input.password);
  const pinHash =
    input.pin === undefined ? undefined : input.pin === null ? null : await hashSecret(input.pin);

  try {
    return await db.transaction().execute(async (trx) => {
      const currentRow = await trx
        .selectFrom('users')
        .selectAll()
        .where('business_id', '=', actor.businessId)
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();

      if (currentRow === undefined) {
        throw new AppError('NOT_FOUND');
      }

      const current = currentRow as UserRow;
      if (actor.id === userId && input.active === false) {
        throw new AppError('FORBIDDEN', {
          message: 'You cannot deactivate your own account.',
        });
      }

      const removingOwner =
        current.role === 'owner' &&
        ((input.role !== undefined && input.role !== 'owner') || input.active === false);
      if (removingOwner) {
        const owners = await trx
          .selectFrom('users')
          .select(sql<number>`count(*)::int`.as('count'))
          .where('business_id', '=', actor.businessId)
          .where('role', '=', 'owner')
          .where('active', '=', true)
          .executeTakeFirst();
        if ((owners?.count ?? 0) <= 1) {
          throw new AppError('FORBIDDEN', {
            message: 'At least one active owner is required.',
          });
        }
      }

      const update: Updateable<UserTable> = {};
      if (input.name !== undefined) {
        update.name = input.name;
      }
      if (input.username !== undefined) {
        update.username = input.username;
      }
      if (input.role !== undefined) {
        update.role = input.role;
      }
      if (input.max_discount_bp !== undefined) {
        update.max_discount_bp = input.max_discount_bp;
      }
      if (input.active !== undefined) {
        update.active = input.active;
      }
      if (passwordHash !== undefined) {
        update.password_hash = passwordHash;
      }
      if (pinHash !== undefined) {
        update.pin_hash = pinHash;
        update.failed_pin_attempts = 0;
        update.pin_locked_until = null;
      }

      const row = await trx
        .updateTable('users')
        .set(update)
        .where('business_id', '=', actor.businessId)
        .where('id', '=', userId)
        .returningAll()
        .executeTakeFirstOrThrow();

      if (passwordHash !== undefined || pinHash !== undefined || input.active === false) {
        await revokeUserSessions(trx, actor.businessId, userId);
      }

      const before = toPublicUser(current);
      const after = toPublicUser(row as UserRow);
      await writeAudit(trx, {
        businessId: actor.businessId,
        actorId: actor.id,
        action: 'user.updated',
        entityType: 'user',
        entityId: userId,
        before,
        after,
      });
      return after;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError('USERNAME_TAKEN');
    }
    throw error;
  }
}
