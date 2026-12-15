import { createUserSchema } from '@barpos/shared';
import { Pool } from 'pg';
import { hashSecret } from './auth/passwords.js';

const BOOTSTRAP_LOCK_KEY = 7_427_274_003;

export interface BootstrapInput {
  databaseUrl: string;
  business: {
    name: string;
    address?: string | null;
    phone?: string | null;
    tin?: string | null;
    timezone?: string;
    receipt_header?: string | null;
    receipt_footer?: string | null;
  };
  owner: {
    name: string;
    username: string;
    password: string;
    pin?: string;
  };
  registerName?: string;
}

export interface BootstrapResult {
  business_id: string;
  owner_id: string;
  register_id: string;
}

function text(value: string | null | undefined, fallback: string | null): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed.length === 0 ? fallback : trimmed;
}

export async function bootstrapPilot(input: BootstrapInput): Promise<BootstrapResult> {
  const businessName = input.business.name.trim();
  if (businessName.length === 0 || businessName.length > 200) {
    throw new Error('The business name must be between 1 and 200 characters.');
  }
  const timezone = text(input.business.timezone, 'Africa/Kampala') ?? 'Africa/Kampala';
  const discountLimit = 10_000;
  const registerName = text(input.registerName, 'Main register') ?? 'Main register';
  const owner = createUserSchema.parse({
    name: input.owner.name,
    username: input.owner.username,
    password: input.owner.password,
    ...(input.owner.pin === undefined ? {} : { pin: input.owner.pin }),
    role: 'owner',
    max_discount_bp: discountLimit,
    active: true,
  });

  const [passwordHash, pinHash] = await Promise.all([
    hashSecret(owner.password),
    owner.pin === undefined ? Promise.resolve(null) : hashSecret(owner.pin),
  ]);

  const pool = new Pool({ connectionString: input.databaseUrl, max: 1 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [BOOTSTRAP_LOCK_KEY]);
    const existing = await client.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM users',
    );
    if ((existing.rows[0]?.count ?? 0) > 0) {
      throw new Error('Users already exist in this database. Use the application to add accounts.');
    }

    const business = await client.query<{ id: string }>(
      `INSERT INTO businesses (
         name, address, phone, tin, currency, timezone, receipt_header, receipt_footer
       ) VALUES ($1, $2, $3, $4, 'UGX', $5, $6, $7)
       RETURNING id`,
      [
        businessName,
        text(input.business.address, null),
        text(input.business.phone, null),
        text(input.business.tin, null),
        timezone,
        text(input.business.receipt_header, businessName),
        text(input.business.receipt_footer, 'Thank you.'),
      ],
    );
    const businessId = business.rows[0]?.id;
    if (businessId === undefined) {
      throw new Error('The business could not be created.');
    }

    const ownerRow = await client.query<{ id: string }>(
      `INSERT INTO users (
         business_id, name, username, password_hash, pin_hash, role, max_discount_bp, active
       ) VALUES ($1, $2, $3, $4, $5, 'owner', $6, true)
       RETURNING id`,
      [businessId, owner.name, owner.username, passwordHash, pinHash, discountLimit],
    );
    const ownerId = ownerRow.rows[0]?.id;
    if (ownerId === undefined) {
      throw new Error('The owner account could not be created.');
    }

    const register = await client.query<{ id: string }>(
      `INSERT INTO registers (business_id, name, active)
       VALUES ($1, $2, true)
       RETURNING id`,
      [businessId, registerName],
    );
    const registerId = register.rows[0]?.id;
    if (registerId === undefined) {
      throw new Error('The first register could not be created.');
    }

    await client.query('COMMIT');
    return {
      business_id: businessId,
      owner_id: ownerId,
      register_id: registerId,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}
