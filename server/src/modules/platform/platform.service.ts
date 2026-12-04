import type { OrganizationStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { hashPassword } from '../../lib/password';
import { writeAuditLog } from '../../lib/audit';
import { RESERVED_SLUGS } from '../../lib/organization';
import { isValidTimezone } from '../organizations/org.service';
import type { Actor } from '../../lib/actor';
import type { ChangeOrganizationStatusInput, CreateOrganizationInput } from './platform.validation';
import { emailAvailable, organizationApprovedEmail, organizationRejectedEmail, sendAccountEmail } from '../../lib/accountEmail';

type Req = import('express').Request;

/**
 * Platform view of organisations: profile, status and COUNTS only. Nothing here reads voters,
 * tokens, votes or results: running the platform never requires looking inside an election (D-006).
 */
export async function listOrganizations() {
  const orgs = await prisma.organization.findMany({
    orderBy: { createdAt: 'desc' },
    include: { _count: { select: { elections: true, memberships: true } } },
  });
  return orgs.map((o) => ({
    id: o.id,
    slug: o.slug,
    name: o.name,
    type: o.type,
    status: o.status,
    contactEmail: o.contactEmail,
    createdAt: o.createdAt,
    approvedAt: o.approvedAt,
    suspendedAt: o.suspendedAt,
    suspensionReason: o.suspensionReason,
    electionCount: o._count.elections,
    memberCount: o._count.memberships,
  }));
}

/** Creates an ACTIVE organisation (platform-created means approved) and its first owner, atomically. */
export async function createOrganization(input: CreateOrganizationInput, actor: Actor, req?: Req) {
  if (RESERVED_SLUGS.has(input.slug)) throw new AppError('This identifier is reserved. Please choose another.', 409);
  if (!isValidTimezone(input.timezone)) throw new AppError('Unknown time zone.', 400);
  if (await prisma.organization.findUnique({ where: { slug: input.slug } })) throw new AppError('An organization with this identifier already exists.', 409);

  const ownerEmail = input.owner.email.trim().toLowerCase();
  const existingOwner = await prisma.user.findFirst({ where: { email: { equals: ownerEmail, mode: 'insensitive' } } });
  if (!existingOwner && (!input.owner.password || !input.owner.fullName)) {
    throw new AppError('The owner has no account yet: provide their full name and an initial password.', 400);
  }
  const passwordHash = existingOwner ? null : await hashPassword(input.owner.password!);

  const { org, ownerId, createdAccount } = await prisma.$transaction(async (tx) => {
    const org = await tx.organization.create({
      data: {
        name: input.name,
        slug: input.slug,
        type: input.type,
        status: 'ACTIVE',
        description: input.description,
        contactEmail: input.contactEmail,
        contactPhone: input.contactPhone,
        timezone: input.timezone,
        defaultCountryCode: input.defaultCountryCode,
        approvedAt: new Date(),
        approvedById: actor.id,
      },
    });
    const owner = existingOwner ?? (await tx.user.create({ data: { email: ownerEmail, fullName: input.owner.fullName!, passwordHash: passwordHash! } }));
    await tx.organizationMembership.create({ data: { organizationId: org.id, userId: owner.id, role: 'ORG_OWNER', createdById: actor.id } });
    return { org, ownerId: owner.id, createdAccount: !existingOwner };
  });

  await writeAuditLog({
    action: 'ORGANIZATION_CREATED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ORGANIZATION',
    targetId: org.id,
    organizationId: org.id,
    metadata: { slug: org.slug, ownerUserId: ownerId, createdOwnerAccount: createdAccount },
    req,
  });
  return org;
}

const ALLOWED: Record<OrganizationStatus, OrganizationStatus[]> = {
  PENDING_APPROVAL: ['ACTIVE', 'REJECTED'],
  ACTIVE: ['SUSPENDED', 'ARCHIVED'],
  SUSPENDED: ['ACTIVE', 'ARCHIVED'],
  REJECTED: ['ARCHIVED'],
  ARCHIVED: [],
};
const NEEDS_REASON: OrganizationStatus[] = ['SUSPENDED', 'REJECTED', 'ARCHIVED'];

/**
 * Approve, reject, suspend, reactivate or archive. A suspended organisation's members can only read
 * its profile, and its elections refuse voters (voter.service.ts getValidToken). Each change is also
 * written to the organisation's own audit trail so its members can see what the platform did.
 */
export async function changeOrganizationStatus(organizationId: string, input: ChangeOrganizationStatusInput, actor: Actor, req?: Req) {
  const org = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!org) throw new AppError('Organization not found', 404);
  if (!ALLOWED[org.status].includes(input.status)) throw new AppError(`Cannot change an organization from ${org.status} to ${input.status}.`, 409);
  if (NEEDS_REASON.includes(input.status) && !input.reason) throw new AppError('A reason is required for this change.', 400);

  const now = new Date();
  const updated = await prisma.organization.update({
    where: { id: org.id },
    data: {
      status: input.status,
      ...(input.status === 'ACTIVE' && org.status === 'PENDING_APPROVAL' ? { approvedAt: now, approvedById: actor.id } : {}),
      ...(input.status === 'SUSPENDED' ? { suspendedAt: now, suspensionReason: input.reason } : {}),
      ...(input.status === 'ACTIVE' && org.status === 'SUSPENDED' ? { suspendedAt: null, suspensionReason: null } : {}),
    },
  });

  await writeAuditLog({
    action: `ORGANIZATION_${input.status === 'ACTIVE' ? (org.status === 'SUSPENDED' ? 'REACTIVATED' : 'APPROVED') : input.status}`,
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ORGANIZATION',
    targetId: org.id,
    organizationId: org.id,
    metadata: { from: org.status, to: input.status, reason: input.reason ?? null },
    req,
  });
  if (org.status === 'PENDING_APPROVAL' && (input.status === 'ACTIVE' || input.status === 'REJECTED')) {
    await notifyOwnersOfDecision(updated, input.status, input.reason ?? null, actor, req);
  }
  return updated;
}

/**
 * Tells the registrant(s) the outcome. Best effort: the decision stands whatever happens to the email,
 * and the result is recorded (counts only) so the platform team can follow up with anyone not reached.
 */
async function notifyOwnersOfDecision(org: { id: string; name: string }, status: 'ACTIVE' | 'REJECTED', reason: string | null, actor: Actor, req?: Req) {
  const owners = await prisma.organizationMembership.findMany({
    where: { organizationId: org.id, role: 'ORG_OWNER' },
    select: { user: { select: { email: true } } },
  });
  let sent = 0;
  let failed = 0;
  if (emailAvailable()) {
    const message = status === 'ACTIVE' ? organizationApprovedEmail({ organizationName: org.name }) : organizationRejectedEmail({ organizationName: org.name, reason });
    const results = await Promise.allSettled(owners.map((o) => sendAccountEmail(o.user.email, message)));
    sent = results.filter((r) => r.status === 'fulfilled').length;
    failed = results.length - sent;
  }
  await writeAuditLog({
    action: 'ORGANIZATION_DECISION_EMAILED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ORGANIZATION',
    targetId: org.id,
    organizationId: org.id,
    metadata: { decision: status === 'ACTIVE' ? 'APPROVED' : 'REJECTED', owners: owners.length, sent, failed, emailConfigured: emailAvailable() },
    req,
  });
}
