import type { Kysely, Transaction } from 'kysely';
import type { Database } from './db/schema.js';

type AuditExecutor = Kysely<Database> | Transaction<Database>;

export interface AuditEvent {
  businessId: string;
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  device?: string | null;
}

export async function writeAudit(db: AuditExecutor, event: AuditEvent): Promise<void> {
  await db
    .insertInto('audit_log')
    .values({
      business_id: event.businessId,
      actor_id: event.actorId ?? null,
      action: event.action,
      entity_type: event.entityType,
      entity_id: event.entityId ?? null,
      before: event.before ?? null,
      after: event.after ?? null,
      reason: event.reason ?? null,
      device: event.device ?? null,
    })
    .execute();
}
