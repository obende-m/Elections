import { Prisma, type PlatformRole } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { writeAuditLog } from '../../lib/audit';
import { channelStatus, platformResendAccount, addressOf } from '../../lib/messaging';
import { capacity, sentToday } from '../../lib/messaging/resend';
import type { Actor } from '../../lib/actor';

type Req = import('express').Request;

/**
 * Platform monitoring and user management (Phase 3). Activity and messaging are reported as COUNTS
 * only: no voter, recipient, message content, ballot or result ever leaves this module.
 */

// ---- Activity ------------------------------------------------------------------------------------

export interface DailyActivity {
  day: string; // YYYY-MM-DD (UTC)
  signIns: number;
  failedSignIns: number;
  newOrganizations: number;
  electionsOpened: number;
  ballotsCast: number;
  messagesSent: number;
  messagesFailed: number;
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export async function getActivity(days: number) {
  const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() - (days - 1)));
  // Columns are `timestamp without time zone` holding UTC, so truncating them directly gives the UTC day
  // (converting with AT TIME ZONE would re-render them in the database session's time zone).
  const dayOf = (col: Prisma.Sql) => Prisma.sql`to_char(date_trunc('day', ${col}), 'YYYY-MM-DD')`;

  const [audits, orgs, ballots, messages, running, runningTotal, last24] = await Promise.all([
    prisma.$queryRaw<{ day: string; action: string; n: bigint }[]>`
      SELECT ${dayOf(Prisma.sql`"timestamp"`)} AS day, action, COUNT(*) AS n FROM audit_logs
      WHERE "timestamp" >= ${since} AND action IN ('ADMIN_LOGIN', 'ADMIN_LOGIN_FAILED', 'ELECTION_OPENED')
      GROUP BY 1, 2`,
    prisma.$queryRaw<{ day: string; n: bigint }[]>`
      SELECT ${dayOf(Prisma.sql`"createdAt"`)} AS day, COUNT(*) AS n FROM organizations WHERE "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<{ day: string; n: bigint }[]>`
      SELECT ${dayOf(Prisma.sql`"hourBucket"`)} AS day, SUM("ballotsCast") AS n FROM activity_buckets WHERE "hourBucket" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<{ day: string; failed: boolean; n: bigint }[]>`
      SELECT ${dayOf(Prisma.sql`"createdAt"`)} AS day, (status IN ('failed', 'bounced', 'undelivered', 'suppressed')) AS failed, COUNT(*) AS n
      FROM message_logs WHERE "createdAt" >= ${since} GROUP BY 1, 2`,
    prisma.$queryRaw<{ organizationId: string; name: string; n: bigint }[]>`
      SELECT o.id AS "organizationId", o.name, COUNT(e.id) AS n FROM elections e JOIN organizations o ON o.id = e."organizationId"
      WHERE e.status = 'ACTIVE' GROUP BY o.id, o.name ORDER BY n DESC, o.name LIMIT 20`,
    prisma.election.count({ where: { status: 'ACTIVE' } }),
    lastDay(),
  ]);

  const series = new Map<string, DailyActivity>();
  for (let i = 0; i < days; i++) {
    const d = new Date(since.getTime() + i * 86_400_000);
    series.set(dayKey(d), { day: dayKey(d), signIns: 0, failedSignIns: 0, newOrganizations: 0, electionsOpened: 0, ballotsCast: 0, messagesSent: 0, messagesFailed: 0 });
  }
  for (const r of audits) {
    const s = series.get(r.day);
    if (!s) continue;
    if (r.action === 'ADMIN_LOGIN') s.signIns += Number(r.n);
    else if (r.action === 'ADMIN_LOGIN_FAILED') s.failedSignIns += Number(r.n);
    else s.electionsOpened += Number(r.n);
  }
  for (const r of orgs) { const s = series.get(r.day); if (s) s.newOrganizations += Number(r.n); }
  for (const r of ballots) { const s = series.get(r.day); if (s) s.ballotsCast += Number(r.n); }
  for (const r of messages) {
    const s = series.get(r.day);
    if (!s) continue;
    if (r.failed) s.messagesFailed += Number(r.n);
    else s.messagesSent += Number(r.n);
  }

  return {
    days,
    series: [...series.values()],
    last24Hours: last24,
    runningElectionsTotal: runningTotal,
    /** The 20 organisations with the most elections running now. */
    runningElections: running.map((r) => ({ organizationId: r.organizationId, organizationName: r.name, running: Number(r.n) })),
  };
}

async function lastDay() {
  const since = new Date(Date.now() - 86_400_000);
  const [signIns, failedSignIns, ballots, messages, failed] = await Promise.all([
    prisma.auditLog.count({ where: { action: 'ADMIN_LOGIN', timestamp: { gte: since } } }),
    prisma.auditLog.count({ where: { action: 'ADMIN_LOGIN_FAILED', timestamp: { gte: since } } }),
    prisma.activityBucket.aggregate({ where: { hourBucket: { gte: since } }, _sum: { ballotsCast: true } }),
    prisma.messageLog.count({ where: { createdAt: { gte: since } } }),
    prisma.messageLog.count({ where: { createdAt: { gte: since }, status: { in: ['failed', 'bounced', 'undelivered', 'suppressed'] } } }),
  ]);
  // Ballots are counted per whole hour, so this covers roughly the last 24 hours.
  return { signIns, failedSignIns, ballotsCast: ballots._sum.ballotsCast ?? 0, messages, messagesFailed: failed };
}

// ---- Messaging providers -------------------------------------------------------------------------

/** Provider configuration (never a secret) and delivery counts for the last 7 days. */
export async function getMessagingStatus() {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const channels = channelStatus();
  const platform = platformResendAccount();
  let email: {
    configured: boolean;
    address: string | null;
    dailyLimit: number | null;
    reserve: number;
    sentToday: number | null;
    remainingToday: number | null;
    pausedUntil: string | null;
  } = { configured: false, address: null, dailyLimit: null, reserve: 0, sentToday: null, remainingToday: null, pausedUntil: null };
  if (platform) {
    const [cap, sent] = await Promise.all([capacity(platform), sentToday(platform)]);
    email = {
      configured: true,
      address: addressOf(platform.from),
      dailyLimit: platform.dailyLimit,
      reserve: platform.reserve,
      sentToday: sent,
      remainingToday: cap.remainingToday,
      pausedUntil: cap.blockedUntil && cap.remainingToday === 0 && cap.blockedUntil > new Date() ? cap.blockedUntil.toISOString() : null,
    };
  }

  const [byStatus, failures, ownAccounts] = await Promise.all([
    prisma.messageLog.groupBy({ by: ['channel', 'status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.messageLog.groupBy({
      by: ['channel', 'errorCode'],
      where: { createdAt: { gte: since }, errorCode: { not: null } },
      _count: { _all: true },
      orderBy: { _count: { channel: 'desc' } },
      take: 10,
    }),
    prisma.organizationEmailSettings.count({ where: { mode: 'OWN_RESEND' } }),
  ]);

  return {
    channels: channels.map((c) => ({ channel: c.channel, available: c.available, provider: c.provider, mode: c.mode })),
    email: { ...email, organizationsOnOwnAccount: ownAccounts },
    last7Days: byStatus.map((r) => ({ channel: r.channel, status: r.status, count: r._count._all })),
    topFailures: failures.map((r) => ({ channel: r.channel, errorCode: r.errorCode, count: r._count._all })),
  };
}

// ---- Users ---------------------------------------------------------------------------------------

export async function listUsers(query: { search?: string; status?: 'active' | 'inactive'; page: number; pageSize: number }) {
  const where: Prisma.UserWhereInput = {
    ...(query.search
      ? { OR: [{ email: { contains: query.search, mode: 'insensitive' } }, { fullName: { contains: query.search, mode: 'insensitive' } }] }
      : {}),
    ...(query.status ? { isActive: query.status === 'active' } : {}),
  };
  const [total, rows] = await prisma.$transaction([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: {
        id: true,
        email: true,
        fullName: true,
        isActive: true,
        platformRole: true,
        createdAt: true,
        memberships: { select: { role: true, status: true, organization: { select: { id: true, name: true, status: true } } } },
      },
    }),
  ]);
  const lastSignIns = rows.length
    ? await prisma.auditLog.groupBy({ by: ['actorId'], where: { action: 'ADMIN_LOGIN', actorId: { in: rows.map((r) => r.id) } }, _max: { timestamp: true } })
    : [];
  const last = new Map(lastSignIns.map((r) => [r.actorId, r._max.timestamp]));
  return {
    users: rows.map((u) => ({
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      isActive: u.isActive,
      platformRole: u.platformRole as PlatformRole | null,
      createdAt: u.createdAt,
      lastSignInAt: last.get(u.id) ?? null,
      memberships: u.memberships.map((m) => ({ organizationId: m.organization.id, organizationName: m.organization.name, organizationStatus: m.organization.status, role: m.role, status: m.status })),
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/**
 * Deactivates or reactivates an account across the whole platform (for example a compromised or abusive
 * account). Deactivation signs the person out everywhere at once: sessions are deleted, and every request
 * already re-checks the account. Nobody changes their own account, and the platform always keeps an active
 * super admin. Memberships are left as they are, so reactivation restores the same access.
 */
export async function setUserActive(userId: string, isActive: boolean, reason: string | undefined, actor: Actor, req?: Req) {
  if (userId === actor.id) throw new AppError('You cannot deactivate or reactivate your own account.', 409);
  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new AppError('User not found', 404);
    if (user.isActive === isActive) return { user, changed: false };
    if (!isActive && user.platformRole === 'PLATFORM_SUPER_ADMIN') {
      await tx.$queryRaw`SELECT id FROM users WHERE "platformRole" = 'PLATFORM_SUPER_ADMIN' FOR UPDATE`;
      const others = await tx.user.count({ where: { platformRole: 'PLATFORM_SUPER_ADMIN', isActive: true, id: { not: user.id } } });
      if (others === 0) throw new AppError('The platform must keep at least one active platform super admin.', 409);
    }
    const updated = await tx.user.update({ where: { id: user.id }, data: { isActive } });
    if (!isActive) await tx.session.deleteMany({ where: { userId: user.id } });
    return { user: updated, changed: true };
  });
  if (result.changed) {
    await writeAuditLog({
      action: isActive ? 'USER_REACTIVATED' : 'USER_DEACTIVATED',
      actorId: actor.id,
      actorRole: actor.role,
      actorName: actor.fullName,
      targetType: 'USER',
      targetId: result.user.id,
      metadata: { email: result.user.email, ...(reason ? { reason } : {}) },
      req,
    });
  }
  return { id: result.user.id, isActive: result.user.isActive };
}
