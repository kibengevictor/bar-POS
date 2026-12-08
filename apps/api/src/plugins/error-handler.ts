import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { DEFAULT_ERROR_MESSAGE, type ApiErrorBody } from '@barpos/shared';
import { AppError } from '../errors.js';

function validationBody(requestId: string, details: unknown): ApiErrorBody {
  return {
    error: {
      code: 'VALIDATION_FAILED',
      message: DEFAULT_ERROR_MESSAGE.VALIDATION_FAILED,
      details,
      request_id: requestId,
    },
  };
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found.',
        request_id: request.id,
      },
    } satisfies ApiErrorBody);
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const requestId = request.id;

    if (error instanceof ZodError) {
      request.log.info({ code: 'VALIDATION_FAILED' }, 'request validation failed');
      reply.status(400).send(
        validationBody(
          requestId,
          error.issues.map((issue) => ({
            path: issue.path.map((part) => String(part)),
            message: issue.message,
            code: issue.code,
          })),
        ),
      );
      return;
    }

    if (error instanceof AppError) {
      if (error.statusCode >= 500) {
        request.log.error({ err: error, code: error.code }, 'application error');
      } else {
        request.log.info({ code: error.code }, 'request rejected');
      }
      reply.status(error.statusCode).send(error.toBody(requestId));
      return;
    }

    if (error.validation !== undefined) {
      request.log.info({ code: 'VALIDATION_FAILED' }, 'fastify validation failed');
      reply.status(400).send(
        validationBody(
          requestId,
          error.validation.map((item) => ({
            path: item.instancePath,
            message: item.message,
          })),
        ),
      );
      return;
    }

    if (typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      request.log.info({ fastifyCode: error.code }, 'request rejected before route');
      reply.status(error.statusCode).send(validationBody(requestId, undefined));
      return;
    }

    request.log.error({ err: error }, 'unhandled request error');
    reply.status(500).send({
      error: {
        code: 'INTERNAL',
        message: DEFAULT_ERROR_MESSAGE.INTERNAL,
        request_id: requestId,
      },
    } satisfies ApiErrorBody);
  });
}
