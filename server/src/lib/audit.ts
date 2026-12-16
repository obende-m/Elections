import type { Request } from 'express';
import { prisma } from './prisma';
import type { Prisma } from '@prisma/client';

export interface AuditLogEntry {
  action: string;
  actorId?: string;
  /** An OrgRole, a PlatformRole, or 'VOTER'. */
  actorRole?: string;
  actorName?: string;
  targetType?: string;
  targetId?: string;
  metadata?: Prisma.InputJsonValue;
  electionId?: string;
  /**
   * Organisation the event belongs to. Defaults to the organisation resolved for the request. When
   * electionId is set the database trigger overrides it with the election's organisation anyway.
   */
  organizationId?: string;
  req?: Request;
}

/**
 * Writes a single AuditLog row. Every security-relevant action in the system should call this.
 * Pass a transaction as `db` to make the action and its record succeed or fail together.
 */
export async function writeAuditLog(entry: AuditLogEntry, db: Pick<Prisma.TransactionClient, 'auditLog'> = prisma): Promise<void> {
  const ipAddress = entry.req?.ip;
  const userAgent = entry.req?.get('user-agent');
  // Every signed-in actor (not a voter, who has no User row) links back to the User table.
  const isUserActor = entry.actorId !== undefined && entry.actorRole !== undefined && entry.actorRole !== 'VOTER';

  await db.auditLog.create({
    data: {
      action: entry.action,
      actorId: entry.actorId,
      actorRole: entry.actorRole,
      actorName: entry.actorName,
      targetType: entry.targetType,
      targetId: entry.targetId,
      metadata: entry.metadata,
      electionId: entry.electionId,
      organizationId: entry.organizationId ?? entry.req?.organization?.id,
      ipAddress,
      userAgent,
      userId: isUserActor ? entry.actorId : undefined,
    },
  });
}

/**
 * Individual voter identity must never surface outside the Vote Records module (see
 * voting.service.ts) — every other consumer of AuditLog rows (analytics.service.ts's
 * recentActivity, report.service.ts's audit report, audit.service.ts's viewer) must redact the
 * actor's name whenever the action was performed by a voter rather than an admin.
 */
export function redactActorName(actorName: string | null, actorRole: string | null): string | null {
  return actorRole === 'VOTER' ? null : actorName;
}
