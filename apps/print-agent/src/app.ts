import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { printDrawerJobSchema, printReceiptJobSchema } from '@barpos/shared';
import type { AgentConfig } from './config.js';
import { buildDrawerKick, buildReceipt } from './escpos.js';
import type { Printer } from './printer.js';

const AGENT_VERSION = '0.1.0';

function errorBody(code: string, message: string, details?: unknown): object {
  return {
    error: {
      code,
      message,
      ...(details === undefined ? {} : { details }),
    },
  };
}

function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (provided === undefined) {
    return false;
  }
  const left = Buffer.from(`Bearer ${expected}`);
  const right = Buffer.from(provided);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function buildAgent(config: AgentConfig, printer: Printer, logger = false): FastifyInstance {
  const app = Fastify({
    logger,
    bodyLimit: 256 * 1024,
  });

  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const origin = request.headers.origin;
    const originAllowed =
      origin !== undefined && (config.origins.includes('*') || config.origins.includes(origin));

    if (origin !== undefined && !originAllowed) {
      return reply.status(403).send(errorBody('ORIGIN_NOT_ALLOWED', 'This origin is not allowed.'));
    }
    if (origin !== undefined) {
      reply.header('access-control-allow-origin', origin);
      reply.header('vary', 'origin');
      reply.header('access-control-allow-headers', 'content-type, authorization');
      reply.header('access-control-allow-methods', 'GET, POST, OPTIONS');
    }
    if (request.method === 'OPTIONS') {
      return reply.status(204).send();
    }
    if (
      config.token !== null &&
      request.url !== '/health' &&
      !tokenMatches(config.token, request.headers.authorization)
    ) {
      return reply
        .header('www-authenticate', 'Bearer')
        .status(401)
        .send(errorBody('UNAUTHORIZED', 'A valid print-agent token is required.'));
    }
    return undefined;
  });

  app.get('/health', async () => ({
    ok: true,
    version: AGENT_VERSION,
    printer: {
      configured: printer.configured,
      transport: printer.transport,
      description: printer.description,
      width: config.width,
    },
  }));

  app.post('/print/receipt', async (request, reply) => {
    const parsed = printReceiptJobSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(
          errorBody(
            'INVALID_PRINT_JOB',
            'The receipt print job is invalid.',
            parsed.error.flatten(),
          ),
        );
    }
    if (!printer.configured) {
      return reply
        .status(503)
        .send(errorBody('PRINTER_NOT_CONFIGURED', 'Set a printer host or device path first.'));
    }

    try {
      await printer.print(buildReceipt(parsed.data, config.width));
      return reply.send({
        ok: true,
        printed_at: new Date().toISOString(),
        target: printer.description,
      });
    } catch (error) {
      request.log.error({ err: error }, 'receipt print failed');
      return reply
        .status(503)
        .send(
          errorBody(
            'PRINTER_UNAVAILABLE',
            error instanceof Error ? error.message : 'The printer did not accept the job.',
          ),
        );
    }
  });

  app.post('/drawer/open', async (request, reply) => {
    const parsed = printDrawerJobSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(
          errorBody('INVALID_DRAWER_JOB', 'The drawer job is invalid.', parsed.error.flatten()),
        );
    }
    if (!printer.configured) {
      return reply
        .status(503)
        .send(errorBody('PRINTER_NOT_CONFIGURED', 'Set a printer host or device path first.'));
    }

    try {
      await printer.print(
        buildDrawerKick(config.drawer.pin, config.drawer.on_ms, config.drawer.off_ms),
      );
      return reply.send({
        ok: true,
        printed_at: new Date().toISOString(),
        target: printer.description,
      });
    } catch (error) {
      request.log.error({ err: error }, 'drawer kick failed');
      return reply
        .status(503)
        .send(
          errorBody(
            'PRINTER_UNAVAILABLE',
            error instanceof Error ? error.message : 'The printer did not accept the job.',
          ),
        );
    }
  });

  return app;
}
