import { runMigrations } from '@barpos/db';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapPilot } from '../src/bootstrap.js';
import { verifySecret } from '../src/auth/passwords.js';
import { createTempDatabase, type TempDatabase } from './temp-database.js';

const suite =
  (process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL) ? describe : describe.skip;

suite('pilot bootstrap', () => {
  let database: TempDatabase;

  beforeAll(async () => {
    const created = await createTempDatabase();
    if (created === null) {
      throw new Error('No test database is available.');
    }
    database = created;
    await runMigrations(database.url);
  });

  afterAll(async () => {
    await database?.drop();
  });

  it('creates the first business, owner and register without demo data', async () => {
    const result = await bootstrapPilot({
      databaseUrl: database.url,
      business: {
        name: 'Pilot Bar',
        address: 'Kampala',
        phone: '+256700000001',
        tin: 'TIN-PILOT',
        receipt_footer: 'Karibu.',
      },
      owner: {
        name: 'Pilot Owner',
        username: 'Pilot.Owner',
        password: 'a-long-pilot-password',
        pin: '2468',
      },
      registerName: 'Counter one',
    });

    expect(result.business_id).toBeTypeOf('string');
    expect(result.owner_id).toBeTypeOf('string');
    expect(result.register_id).toBeTypeOf('string');

    const pool = new Pool({ connectionString: database.url });
    try {
      const user = await pool.query<{
        username: string;
        password_hash: string;
        pin_hash: string | null;
        role: string;
        max_discount_bp: number;
      }>(
        `SELECT username, password_hash, pin_hash, role, max_discount_bp
           FROM users WHERE id = $1`,
        [result.owner_id],
      );
      expect(user.rows[0]).toMatchObject({
        username: 'pilot.owner',
        role: 'owner',
        max_discount_bp: 10_000,
      });
      expect(await verifySecret(user.rows[0]?.password_hash, 'a-long-pilot-password')).toBe(true);
      expect(await verifySecret(user.rows[0]?.pin_hash, '2468')).toBe(true);

      const register = await pool.query<{ name: string; active: boolean }>(
        'SELECT name, active FROM registers WHERE id = $1',
        [result.register_id],
      );
      expect(register.rows[0]).toEqual({ name: 'Counter one', active: true });

      const business = await pool.query<{ name: string; receipt_header: string | null }>(
        'SELECT name, receipt_header FROM businesses WHERE id = $1',
        [result.business_id],
      );
      expect(business.rows[0]).toEqual({ name: 'Pilot Bar', receipt_header: 'Pilot Bar' });
    } finally {
      await pool.end();
    }
  });

  it('refuses to bootstrap a database that already has users', async () => {
    await expect(
      bootstrapPilot({
        databaseUrl: database.url,
        business: { name: 'Second Bar' },
        owner: {
          name: 'Second Owner',
          username: 'second',
          password: 'another-long-password',
        },
      }),
    ).rejects.toThrow('Users already exist in this database.');
  });
});
