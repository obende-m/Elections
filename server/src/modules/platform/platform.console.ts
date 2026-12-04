import type { PlatformRole, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { writeAuditLog } from '../../lib/audit';
import { getSmsConfig } from '../../lib/sms';
import { getWhatsappConfig, whatsappMode } from '../../lib/whatsapp';
import type { Actor } from '../../lib/actor';
import { registrationOpen } from './platform.settings';

type Req = import('express').Request;

/**
 * Platform console (Phase 3). Everything here is about running the platform: organisations, staff,
 * platform-level security events and system health. Nothing reads voters, tokens, ballots or results.
 */

/** Audit actions the platform performs on organisations (platform trail + organisation detail). */
export const PLATFORM_ORG_ACTIONS = [
  'ORGANIZATION_CREATED',
  'ORGANIZATION_REGISTERED',
  'ORGANIZATION_APPROVED',
  'ORGANIZATION_REJECTED',
  'ORGANIZATION_SUSPENDED',
  'ORGANIZATION_REACTIVATED',
  'ORGANIZATION_ARCHIVED',
];

/** Platform-wide numbers. Counts only. */
export async function getOverview() {
  const [orgsByStatus, electionsByStatus, memberships, users, staff, pending] = await Promise.all([
    prisma.organization.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.election.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.organizationMembership.count({ where: { status: 'ACTIVE' } }),
    prisma.user.count({ where: { isActive: true } }),
    prisma.user.count({ where: { platformRole: { not: null }, isActive: true } }),
    prisma.organization.findMany({
      where: { status: 'PENDING_APPROVAL' },
      orderBy: { createdAt: 'asc' },
      take: 10,
      select: { id: true, name: true, slug: true, type: true, contactEmail: true, createdAt: true },
    }),
  ]);
  return {
    organizations: Object.fromEntries(orgsByStatus.map((r) => [r.status, r._count._all])),
    elections: Object.fromEntries(electionsByStatus.map((r) => [r.status, r._count._all])),
    activeMemberships: memberships,
    activeUsers: users,
    platformStaff: staff,
    pendingApprovals: pending,
  };
}

/**
 * One organisation as the platform needs it: profile, status, counts, platform history, and its owners'
 * names and emails (the people the platform must be able to contact). Never voters, ballots or results.
 */
export async function getOrganizationDetail(organizationId: string) {
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    include: {
      _count: { select: { elections: true, memberships: true } },
      subscription: { include: { plan: true } },
      emailSettings: { select: { mode: true } },
    },
  });
  if (!org) throw new AppError('Organization not found', 404);
  const [owners, electionsByStatus, history, defaultPlan] = await Promise.all([
    prisma.organizationMembership.findMany({
      where: { organizationId, role: 'ORG_OWNER' },
      select: { status: true, user: { select: { fullName: true, email: true } } },
    }),
    prisma.election.groupBy({ by: ['status'], where: { organizationId }, _count: { _all: true } }),
    prisma.auditLog.findMany({
      where: { organizationId, action: { in: PLATFORM_ORG_ACTIONS } },
      orderBy: { timestamp: 'desc' },
      take: 20,
      select: { id: true, action: true, actorName: true, timestamp: true, metadata: true },
    }),
    org.subscription ? Promise.resolve(null) : prisma.plan.findFirst({ where: { isDefault: true } }),
  ]);
  const plan = org.subscription?.plan ?? defaultPlan;
  return {
    organization: {
      id: org.id,
      slug: org.slug,
      name: org.name,
      type: org.type,
      status: org.status,
      description: org.description,
      contactEmail: org.contactEmail,
      contactPhone: org.contactPhone,
      website: org.website,
      registrationNumber: org.registrationNumber,
      timezone: org.timezone,
      defaultCountryCode: org.defaultCountryCode,
      createdAt: org.createdAt,
      approvedAt: org.approvedAt,
      suspendedAt: org.suspendedAt,
      suspensionReason: org.suspensionReason,
    },
    counts: {
      elections: org._count.elections,
      members: org._count.memberships,
      electionsByStatus: Object.fromEntries(electionsByStatus.map((r) => [r.status, r._count._all])),
    },
    owners: owners.map((o) => ({ fullName: o.user.fullName, email: o.user.email, status: o.status })),
    // Billing placeholder (D-028): no subscription row means the default plan.
    plan: plan ? { code: plan.code, name: plan.name, status: org.subscription?.status ?? 'ACTIVE', isDefault: !org.subscription } : null,
    emailMode: org.emailSettings?.mode ?? 'PLATFORM',
    history,
  };
}

const STAFF_SELECT = { id: true, email: true, fullName: true, platformRole: true, isActive: true, createdAt: true } as const;

export async function listPlatformStaff() {
  return prisma.user.findMany({ where: { platformRole: { not: null } }, orderBy: [{ platformRole: 'asc' }, { createdAt: 'asc' }], select: STAFF_SELECT });
}

/**
 * Grants, changes or removes (role = null) a platform role on an EXISTING account. Platform roles give no
 * organisation access, so memberships are never touched. Nobody changes their own role, and the platform
 * always keeps at least one active PLATFORM_SUPER_ADMIN (checked with the super-admin rows locked).
 */
export async function setPlatformRole(email: string, role: PlatformRole | null, actor: Actor, req?: Req) {
  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findFirst({ where: { email: { equals: email.trim(), mode: 'insensitive' } } });
    if (!user) throw new AppError('No account with this email exists. The person needs an account first.', 404);
    if (user.id === actor.id) throw new AppError('You cannot change your own platform role.', 409);
    if (user.platformRole === role) return { user, from: user.platformRole, changed: false };
    if (user.platformRole === 'PLATFORM_SUPER_ADMIN') {
      await tx.$queryRaw`SELECT id FROM users WHERE "platformRole" = 'PLATFORM_SUPER_ADMIN' FOR UPDATE`;
      const others = await tx.user.count({ where: { platformRole: 'PLATFORM_SUPER_ADMIN', isActive: true, id: { not: user.id } } });
      if (others === 0) throw new AppError('The platform must keep at least one active platform super admin.', 409);
    }
    const updated = await tx.user.update({ where: { id: user.id }, data: { platformRole: role } });
    return { user: updated, from: user.platformRole, changed: true };
  });
  if (result.changed) {
    await writeAuditLog({
      action: role ? 'PLATFORM_ROLE_GRANTED' : 'PLATFORM_ROLE_REVOKED',
      actorId: actor.id,
      actorRole: actor.role,
      actorName: actor.fullName,
      targetType: 'USER',
      targetId: result.user.id,
      metadata: { email: result.user.email, from: result.from, to: role },
      req,
    });
  }
  const u = result.user;
  return { id: u.id, email: u.email, fullName: u.fullName, platformRole: u.platformRole, isActive: u.isActive, createdAt: u.createdAt };
}

/**
 * The platform's own trail: events that belong to no organisation (sign-ins, platform role changes,
 * unknown voting-link probes) plus what the platform did to organisations. Organisation-internal events
 * (voters, ballots, members, elections) are never included, and voter names are never shown.
 */
export async function listPlatformAudit(query: { page: number; pageSize: number; action?: string }) {
  const where: Prisma.AuditLogWhereInput = {
    AND: [
      { OR: [{ organizationId: null, electionId: null }, { action: { in: PLATFORM_ORG_ACTIONS } }] },
      ...(query.action ? [{ action: query.action }] : []),
    ],
  };
  const [total, rows] = await prisma.$transaction([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: { timestamp: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: { id: true, timestamp: true, action: true, actorName: true, actorRole: true, targetType: true, targetId: true, ipAddress: true, organization: { select: { name: true } } },
    }),
  ]);
  return {
    entries: rows.map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      action: r.action,
      actorName: r.actorRole === 'VOTER' ? null : r.actorName,
      actorRole: r.actorRole,
      targetType: r.targetType,
      targetId: r.targetId,
      ipAddress: r.ipAddress,
      organizationName: r.organization?.name ?? null,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** Whether each dependency is reachable or configured. Never reports a secret's value. */
export async function getHealth() {
  const started = Date.now();
  let database: 'ok' | 'error' = 'ok';
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    database = 'error';
  }
  return {
    database,
    databaseLatencyMs: Date.now() - started,
    messaging: { sms: getSmsConfig() !== null, whatsapp: whatsappMode(getWhatsappConfig()) },
    storage: { candidatePhotos: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) },
    publicRegistration: await registrationOpen(),
    uptimeSeconds: Math.round(process.uptime()),
    nodeVersion: process.version,
    environment: process.env.NODE_ENV ?? 'development',
  };
}
