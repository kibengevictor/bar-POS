import { runMigrations, runSeed } from '@barpos/db';
import type { ApiErrorBody } from '@barpos/shared';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { closeDb, createDb, type DbContext } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';
import { testConfig } from './helpers.js';
import { createTempDatabase } from './temp-database.js';

const DEMO_BUSINESS = '11111111-1111-4111-8111-111111111111';
const DEMO_OWNER = '11111111-1111-4111-8111-111111111101';
const DEMO_PASSWORD = 'barpos-dev-password';
const database = await createTempDatabase();
const suite = database === null ? describe.skip : describe;

suite('authentication and users', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let context: DbContext;
  let pool: Pool;
  let ownerId: string;
  let ownerToken: string;
  let cashierToken: string;

  beforeAll(async () => {
    await runMigrations(database!.url);
    await runSeed(database!.url);
    const config = testConfig({ databaseUrl: database!.url, pinMaxAttempts: 3 });
    const logger = createLogger(config);
    context = createDb(config);
    app = await buildApp({ config, logger, db: context });
    pool = new Pool({ connectionString: database!.url });
  });

  afterAll(async () => {
    if (app !== undefined) {
      await app.close();
    }
    if (context !== undefined) {
      await closeDb(context);
    }
    if (pool !== undefined) {
      await pool.end();
    }
    await database!.drop();
  });

  function bearer(token: string): { authorization: string } {
    return { authorization: `Bearer ${token}` };
  }

  async function login(
    username: string,
    password = DEMO_PASSWORD,
    businessId?: string,
  ): Promise<Awaited<ReturnType<typeof app.inject>>> {
    return app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password, business_id: businessId },
    });
  }

  async function pinLogin(
    username: string,
    pin: string,
  ): Promise<Awaited<ReturnType<typeof app.inject>>> {
    return app.inject({
      method: 'POST',
      url: '/api/v1/auth/pin-login',
      payload: { username, pin },
    });
  }

  it('logs in with a password and resolves the current user from the bearer token', async () => {
    const response = await login('OWNER');
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      token: string;
      token_type: string;
      expires_at: string;
      user: { id: string; username: string; role: string; business_id: string };
    };
    expect(body.token).toBeTypeOf('string');
    expect(body.token_type).toBe('Bearer');
    expect(body.expires_at).toBeTypeOf('string');
    expect(body.user).toMatchObject({
      username: 'owner',
      role: 'owner',
      business_id: DEMO_BUSINESS,
    });
    expect(response.body).not.toContain('password_hash');
    expect(response.body).not.toContain('pin_hash');

    ownerId = body.user.id;
    ownerToken = body.token;

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(ownerToken),
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({
      user: {
        id: ownerId,
        business_id: DEMO_BUSINESS,
        name: 'Demo Owner',
        username: 'owner',
        role: 'owner',
        max_discount_bp: 10_000,
      },
    });

    const audit = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit_log WHERE action = 'auth.login' AND actor_id = $1`,
      [ownerId],
    );
    expect(audit.rows[0]?.count).toBeGreaterThan(0);
  });

  it('uses the same generic failure for a wrong password and an unknown user', async () => {
    const wrong = await login('owner', 'not-the-password');
    const missing = await login('nobody-here', 'not-the-password');

    expect(wrong.statusCode).toBe(401);
    expect(missing.statusCode).toBe(401);
    expect((wrong.json() as ApiErrorBody).error.code).toBe('INVALID_CREDENTIALS');
    expect((missing.json() as ApiErrorBody).error.code).toBe('INVALID_CREDENTIALS');
  });

  it('logs in with a PIN and revokes the token on logout', async () => {
    const response = await pinLogin('cashier', '1234');
    expect(response.statusCode).toBe(200);
    const body = response.json() as { token: string; user: { role: string } };
    expect(body.user.role).toBe('cashier');
    cashierToken = body.token;

    const logout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: bearer(cashierToken),
    });
    expect(logout.statusCode).toBe(204);

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(cashierToken),
    });
    expect(me.statusCode).toBe(401);

    const revoked = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM auth_sessions WHERE revoked_at IS NOT NULL`,
    );
    expect(revoked.rows[0]?.count).toBeGreaterThan(0);
  });

  it('locks PIN login after repeated failures and unlocks after the window', async () => {
    await pool.query(
      `UPDATE users SET failed_pin_attempts = 0, pin_locked_until = NULL WHERE username = 'manager'`,
    );

    const first = await pinLogin('manager', '9999');
    const second = await pinLogin('manager', '9999');
    const third = await pinLogin('manager', '9999');
    const fourth = await pinLogin('manager', '1234');

    expect(first.statusCode).toBe(401);
    expect(second.statusCode).toBe(401);
    expect(third.statusCode).toBe(429);
    expect(fourth.statusCode).toBe(429);
    expect((third.json() as ApiErrorBody).error.code).toBe('PIN_LOCKED');

    const locked = await pool.query<{ failed_pin_attempts: number; pin_locked_until: Date | null }>(
      `SELECT failed_pin_attempts, pin_locked_until FROM users WHERE username = 'manager'`,
    );
    expect(locked.rows[0]?.failed_pin_attempts).toBe(3);
    expect(locked.rows[0]?.pin_locked_until).toBeInstanceOf(Date);

    await pool.query(
      `UPDATE users
          SET failed_pin_attempts = 0, pin_locked_until = now() - interval '1 minute'
        WHERE username = 'manager'`,
    );
    const unlocked = await pinLogin('manager', '1234');
    expect(unlocked.statusCode).toBe(200);
  });

  it('expires bearer tokens', async () => {
    const response = await login('manager');
    const token = (response.json() as { token: string }).token;
    await pool.query(
      `UPDATE auth_sessions
          SET created_at = now() - interval '2 hours',
              expires_at = now() - interval '1 second'
        WHERE token_hash = $1`,
      [
        // The API stores only the HMAC of the token; expire the only live manager session.
        (
          await pool.query<{ token_hash: string }>(
            `SELECT token_hash FROM auth_sessions
            WHERE user_id = (SELECT id FROM users WHERE username = 'manager')
              AND revoked_at IS NULL
            ORDER BY created_at DESC LIMIT 1`,
          )
        ).rows[0]!.token_hash,
      ],
    );

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(token),
    });
    expect(me.statusCode).toBe(401);
  });

  it('enforces owner-only user management', async () => {
    const manager = await login('manager');
    const managerToken = (manager.json() as { token: string }).token;

    const ownerList = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: bearer(ownerToken),
    });
    const managerList = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: bearer(managerToken),
    });
    const anonymousList = await app.inject({ method: 'GET', url: '/api/v1/users' });

    expect(ownerList.statusCode).toBe(200);
    expect(managerList.statusCode).toBe(403);
    expect(anonymousList.statusCode).toBe(401);
    expect((managerList.json() as ApiErrorBody).error.code).toBe('FORBIDDEN');
    expect((anonymousList.json() as ApiErrorBody).error.code).toBe('UNAUTHENTICATED');

    const managerCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: bearer(managerToken),
      payload: {
        name: 'Denied User',
        username: 'denied-user',
        password: 'denied-password-123',
        role: 'cashier',
      },
    });
    expect(managerCreate.statusCode).toBe(403);
  });

  it('creates, reads, updates, and deactivates users', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: bearer(ownerToken),
      payload: {
        name: 'New Cashier',
        username: 'New.Cashier',
        password: 'another-long-password',
        pin: '4321',
        role: 'cashier',
        max_discount_bp: 500,
      },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json() as {
      user: {
        id: string;
        username: string;
        role: string;
        max_discount_bp: number;
        pin_set: boolean;
        active: boolean;
      };
    };
    expect(createdBody.user).toMatchObject({
      username: 'new.cashier',
      role: 'cashier',
      max_discount_bp: 500,
      pin_set: true,
      active: true,
    });
    expect(created.body).not.toContain('password_hash');
    expect(created.body).not.toContain('pin_hash');

    const userId = createdBody.user.id;
    const fetched = await app.inject({
      method: 'GET',
      url: `/api/v1/users/${userId}`,
      headers: bearer(ownerToken),
    });
    expect(fetched.statusCode).toBe(200);
    expect((fetched.json() as { user: { username: string } }).user.username).toBe('new.cashier');

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: bearer(ownerToken),
      payload: {
        name: 'Duplicate',
        username: 'new.cashier',
        password: 'another-long-password',
        role: 'cashier',
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect((duplicate.json() as ApiErrorBody).error.code).toBe('USERNAME_TAKEN');

    const userLogin = await login('new.cashier', 'another-long-password');
    expect(userLogin.statusCode).toBe(200);
    const userToken = (userLogin.json() as { token: string }).token;

    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${userId}`,
      headers: bearer(ownerToken),
      payload: { active: false },
    });
    expect(updated.statusCode).toBe(200);
    expect((updated.json() as { user: { active: boolean } }).user.active).toBe(false);

    const afterDeactivate = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(userToken),
    });
    expect(afterDeactivate.statusCode).toBe(401);

    const loginAfterDeactivate = await login('new.cashier', 'another-long-password');
    expect(loginAfterDeactivate.statusCode).toBe(401);
  });

  it('prevents self-deactivation and removing the last owner', async () => {
    const self = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${ownerId}`,
      headers: bearer(ownerToken),
      payload: { active: false },
    });
    expect(self.statusCode).toBe(403);

    const lastOwner = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${ownerId}`,
      headers: bearer(ownerToken),
      payload: { role: 'manager' },
    });
    expect(lastOwner.statusCode).toBe(403);
    expect((lastOwner.json() as ApiErrorBody).error.message).toMatch(/active owner/i);
  });

  it('keeps user reads and login lookups inside the business', async () => {
    const otherBusiness = randomUUID();
    await pool.query(`INSERT INTO businesses (id, name) VALUES ($1, 'Other Bar')`, [otherBusiness]);
    await pool.query(
      `INSERT INTO users (business_id, name, username, password_hash, pin_hash, role)
       SELECT $1, 'Other Owner', 'other-owner', password_hash, pin_hash, 'owner'
         FROM users
        WHERE business_id = $2 AND username = 'owner'`,
      [otherBusiness, DEMO_BUSINESS],
    );
    await pool.query(
      `INSERT INTO users (business_id, name, username, password_hash, role)
       SELECT $1, 'Other Owner Duplicate', 'owner', password_hash, 'owner'
         FROM users
        WHERE business_id = $2 AND username = 'owner'`,
      [otherBusiness, DEMO_BUSINESS],
    );

    const other = await login('other-owner');
    expect(other.statusCode).toBe(200);
    const otherToken = (other.json() as { token: string }).token;

    const otherUsers = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: bearer(otherToken),
    });
    expect(otherUsers.statusCode).toBe(200);
    const rows = (otherUsers.json() as { users: { username: string; business_id: string }[] })
      .users;
    expect(rows.every((user) => user.business_id === otherBusiness)).toBe(true);

    const crossTenant = await app.inject({
      method: 'GET',
      url: `/api/v1/users/${DEMO_OWNER}`,
      headers: bearer(otherToken),
    });
    expect(crossTenant.statusCode).toBe(404);

    const ambiguous = await login('owner');
    expect(ambiguous.statusCode).toBe(401);

    const scoped = await login('owner', DEMO_PASSWORD, DEMO_BUSINESS);
    expect(scoped.statusCode).toBe(200);
  });
});
