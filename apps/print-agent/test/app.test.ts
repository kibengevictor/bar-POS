import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildAgent } from '../src/app.js';
import type { AgentConfig } from '../src/config.js';
import type { Printer } from '../src/printer.js';

const origin = 'http://localhost:5173';

const config: AgentConfig = {
  host: '127.0.0.1',
  port: 9101,
  origins: [origin],
  token: null,
  width: 48,
  printer: { transport: 'none' },
  drawer: { pin: 0, on_ms: 25, off_ms: 250 },
};

const job = {
  version: 1,
  kind: 'test',
  business: {
    name: 'Demo Bar',
    address: null,
    phone: null,
    tin: null,
    receipt_header: 'Demo Bar',
    receipt_footer: 'Thank you.',
    timezone: 'Africa/Kampala',
  },
  receipt_no: null,
  register_name: 'Main',
  cashier_name: 'Amina',
  table_label: null,
  created_at: '2026-12-15T10:00:00.000Z',
  lines: [],
  totals: {
    total: 0,
    tax_total: 0,
    discount_total: 0,
    paid_total: 0,
    change_total: 0,
  },
  payments: [],
};

class FakePrinter implements Printer {
  readonly configured = true;
  readonly transport = 'file' as const;
  readonly description = '/dev/fake-printer';
  readonly jobs: Uint8Array[] = [];

  print(data: Uint8Array): Promise<void> {
    this.jobs.push(data);
    return Promise.resolve();
  }
}

const apps: FastifyInstance[] = [];

function makeApp(overrides?: Partial<AgentConfig>): { app: FastifyInstance; printer: FakePrinter };
function makeApp<T extends Printer>(
  overrides: Partial<AgentConfig>,
  printer: T,
): { app: FastifyInstance; printer: T };
function makeApp(overrides: Partial<AgentConfig> = {}, printer: Printer = new FakePrinter()) {
  const app = buildAgent({ ...config, ...overrides }, printer);
  apps.push(app);
  return { app, printer };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('print agent HTTP API', () => {
  it('reports health and accepts a receipt job from an allowed origin', async () => {
    const { app, printer } = makeApp();
    const health = await app.inject({ method: 'GET', url: '/health', headers: { origin } });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({
      ok: true,
      printer: { configured: true, transport: 'file' },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/print/receipt',
      headers: { origin },
      payload: job,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, target: '/dev/fake-printer' });
    expect(printer.jobs).toHaveLength(1);
    expect(Buffer.from(printer.jobs[0]!).toString('latin1')).toContain('PRINTER TEST');
  });

  it('opens the drawer through the printer', async () => {
    const { app, printer } = makeApp();
    const response = await app.inject({
      method: 'POST',
      url: '/drawer/open',
      headers: { origin },
      payload: { version: 1, reason: 'cash_sale', receipt_no: 'R-000001' },
    });

    expect(response.statusCode).toBe(200);
    expect([...printer.jobs[0]!]).toEqual([0x1b, 0x40, 0x1b, 0x70, 0, 13, 125]);
  });

  it('handles CORS preflight and rejects unknown origins', async () => {
    const { app } = makeApp();
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/print/receipt',
      headers: { origin },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(origin);

    const rejected = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'http://evil.example' },
    });
    expect(rejected.statusCode).toBe(403);
  });

  it('requires a bearer token when one is configured', async () => {
    const { app } = makeApp({ token: 'secret' });
    const missing = await app.inject({
      method: 'POST',
      url: '/print/receipt',
      headers: { origin },
      payload: job,
    });
    expect(missing.statusCode).toBe(401);

    const accepted = await app.inject({
      method: 'POST',
      url: '/print/receipt',
      headers: { origin, authorization: 'Bearer secret' },
      payload: job,
    });
    expect(accepted.statusCode).toBe(200);
  });

  it('rejects invalid jobs and reports an unconfigured printer', async () => {
    const { app } = makeApp();
    const invalid = await app.inject({
      method: 'POST',
      url: '/print/receipt',
      headers: { origin },
      payload: { ...job, totals: { ...job.totals, total: -1 } },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ error: { code: 'INVALID_PRINT_JOB' } });

    const missing = makeApp(
      {},
      {
        configured: false,
        transport: 'none',
        description: 'not configured',
        print: () => Promise.reject(new Error('not configured')),
      },
    );
    const unavailable = await missing.app.inject({
      method: 'POST',
      url: '/print/receipt',
      headers: { origin },
      payload: job,
    });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json()).toMatchObject({ error: { code: 'PRINTER_NOT_CONFIGURED' } });
  });
});
