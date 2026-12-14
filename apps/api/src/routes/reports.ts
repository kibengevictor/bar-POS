import {
  auditReportQuerySchema,
  openTabsQuerySchema,
  reportRangeQuerySchema,
  type ReportFormat,
} from '@barpos/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  createAuthenticate,
  mustAuth,
  requirePermission,
  type AuthDependencies,
} from '../plugins/auth.js';
import { auditCsv, openTabsCsv, salesCsv, stockCsv, voidsRefundsCsv } from '../reports/csv.js';
import {
  auditReport,
  openTabsReport,
  salesReport,
  stockReport,
  voidsRefundsReport,
} from '../reports/service.js';

function isCsv(format: ReportFormat | undefined): boolean {
  return format === 'csv';
}

function sendCsv(reply: FastifyReply, filename: string, csv: string): FastifyReply {
  return reply
    .header('content-type', 'text/csv; charset=utf-8')
    .header('content-disposition', `attachment; filename="${filename}"`)
    .send(csv);
}

export function registerReportRoutes(app: FastifyInstance, deps: AuthDependencies): void {
  const authenticate = createAuthenticate(deps);

  app.get(
    '/reports/sales',
    { preHandler: [authenticate, requirePermission('reports:view')] },
    async (request, reply) => {
      const query = reportRangeQuerySchema.parse(request.query);
      const report = await salesReport(deps.db, mustAuth(request).user.businessId, query);
      if (isCsv(query.format)) {
        return sendCsv(reply, `sales-${query.from}-to-${query.to}.csv`, salesCsv(report));
      }
      return report;
    },
  );

  app.get(
    '/reports/open-tabs',
    { preHandler: [authenticate, requirePermission('reports:view')] },
    async (request, reply) => {
      const query = openTabsQuerySchema.parse(request.query);
      const report = await openTabsReport(deps.db, mustAuth(request).user.businessId);
      if (isCsv(query.format)) {
        return sendCsv(reply, 'open-tabs.csv', openTabsCsv(report));
      }
      return report;
    },
  );

  app.get(
    '/reports/stock',
    { preHandler: [authenticate, requirePermission('reports:view')] },
    async (request, reply) => {
      const query = reportRangeQuerySchema.parse(request.query);
      const report = await stockReport(deps.db, mustAuth(request).user.businessId, query);
      if (isCsv(query.format)) {
        return sendCsv(reply, `stock-${query.from}-to-${query.to}.csv`, stockCsv(report));
      }
      return report;
    },
  );

  app.get(
    '/reports/voids-refunds',
    { preHandler: [authenticate, requirePermission('reports:view')] },
    async (request, reply) => {
      const query = reportRangeQuerySchema.parse(request.query);
      const report = await voidsRefundsReport(deps.db, mustAuth(request).user.businessId, query);
      if (isCsv(query.format)) {
        return sendCsv(
          reply,
          `voids-refunds-${query.from}-to-${query.to}.csv`,
          voidsRefundsCsv(report),
        );
      }
      return report;
    },
  );

  app.get(
    '/reports/audit',
    { preHandler: [authenticate, requirePermission('audit:view')] },
    async (request, reply) => {
      const query = auditReportQuerySchema.parse(request.query);
      const report = await auditReport(deps.db, mustAuth(request).user.businessId, query);
      if (isCsv(query.format)) {
        return sendCsv(reply, `audit-${query.from}-to-${query.to}.csv`, auditCsv(report));
      }
      return report;
    },
  );
}
