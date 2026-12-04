import type { MembershipStatus, OrgRole, OrganizationMembership, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { hashPassword } from '../../lib/password';
import { writeAuditLog } from '../../lib/audit';
import { canManageRole } from '../../lib/permissions';
import type { Actor } from '../../lib/actor';
import type { AddMemberInput } from './members.validation';

type Req = import('express').Request;

export interface MemberView {
  membershipId: string;
  userId: string;
  email: string;
  fullName: string;
  role: OrgRole;
  status: MembershipStatus;
  accountActive: boolean;
  createdAt: Date;
}

const MEMBER_INCLUDE = { user: { select: { id: true, email: true, fullName: true, isActive: true } } } as const;
type MemberRow = OrganizationMembership & { user: { id: string; email: string; fullName: string; isActive: boolean } };

function toView(m: MemberRow): MemberView {
  return {
    membershipId: m.id,
    userId: m.user.id,
    email: m.user.email,
    fullName: m.user.fullName,
    role: m.role,
    status: m.status,
    accountActive: m.user.isActive,
    createdAt: m.createdAt,
  };
}

export async function listMembers(organizationId: string): Promise<MemberView[]> {
  const rows = await prisma.organizationMembership.findMany({
    where: { organizationId },
    include: MEMBER_INCLUDE,
    orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.map(toView);
}

async function getMember(db: Prisma.TransactionClient | typeof prisma, organizationId: string, membershipId: string): Promise<MemberRow> {
  const member = await db.organizationMembership.findFirst({ where: { id: membershipId, organizationId }, include: MEMBER_INCLUDE });
  if (!member) throw new AppError('Member not found', 404);
  return member;
}

function assertCanManage(actorMembership: OrganizationMembership, target: MemberRow, nextRole?: OrgRole) {
  if (target.userId === actorMembership.userId) throw new AppError('You cannot change your own membership.', 409);
  if (!canManageRole(actorMembership.role, target.role)) throw new AppError('You cannot manage members with this role.', 403);
  if (nextRole && !canManageRole(actorMembership.role, nextRole)) throw new AppError('You cannot assign this role.', 403);
}

/**
 * Every organisation must keep at least one active owner. Owner rows are locked first so two owners
 * demoting each other concurrently cannot both succeed.
 */
async function assertNotLastOwner(tx: Prisma.TransactionClient, organizationId: string, target: MemberRow) {
  if (target.role !== 'ORG_OWNER' || target.status !== 'ACTIVE') return;
  await tx.$queryRaw`SELECT id FROM organization_memberships WHERE "organizationId" = ${organizationId} AND role = 'ORG_OWNER' FOR UPDATE`;
  const owners = await tx.organizationMembership.count({ where: { organizationId, role: 'ORG_OWNER', status: 'ACTIVE' } });
  if (owners <= 1) throw new AppError('An organization must keep at least one active owner.', 409);
}

function audit(action: string, organizationId: string, actor: Actor, target: { id: string; userId: string }, metadata: Prisma.InputJsonValue, req?: Req) {
  return writeAuditLog({
    action,
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'MEMBERSHIP',
    targetId: target.id,
    organizationId,
    metadata,
    req,
  });
}

/**
 * Adds a person to this organisation. An existing account is linked as-is: its name, password and
 * other memberships are never touched from here, because they are not this organisation's to change.
 * A new account needs an initial password, which the person should change after first sign-in.
 */
export async function addMember(organizationId: string, input: AddMemberInput, actorMembership: OrganizationMembership, actor: Actor, req?: Req): Promise<MemberView> {
  if (!canManageRole(actorMembership.role, input.role)) throw new AppError('You cannot assign this role.', 403);
  const email = input.email.trim().toLowerCase();

  // Case-insensitive: accounts carried over from the original system may have mixed-case emails.
  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  let userId: string;
  let createdAccount = false;
  if (existing) {
    const already = await prisma.organizationMembership.findUnique({ where: { userId_organizationId: { userId: existing.id, organizationId } } });
    if (already) throw new AppError('This person is already a member of this organization.', 409);
    userId = existing.id;
  } else {
    if (!input.password) throw new AppError('An initial password is required to create a new account.', 400);
    if (!input.fullName) throw new AppError('Full name is required to create a new account.', 400);
    const user = await prisma.user.create({ data: { email, fullName: input.fullName, passwordHash: await hashPassword(input.password) } });
    userId = user.id;
    createdAccount = true;
  }

  const member = await prisma.organizationMembership.create({
    data: { organizationId, userId, role: input.role, createdById: actor.id },
    include: MEMBER_INCLUDE,
  });
  await audit('MEMBER_ADDED', organizationId, actor, member, { email, role: input.role, createdAccount }, req);
  return toView(member);
}

export async function changeMemberRole(organizationId: string, membershipId: string, role: OrgRole, actorMembership: OrganizationMembership, actor: Actor, req?: Req): Promise<MemberView> {
  const result = await prisma.$transaction(async (tx) => {
    const target = await getMember(tx, organizationId, membershipId);
    assertCanManage(actorMembership, target, role);
    if (target.role === role) return { target, changed: false };
    if (role !== 'ORG_OWNER') await assertNotLastOwner(tx, organizationId, target);
    const updated = await tx.organizationMembership.update({ where: { id: target.id }, data: { role }, include: MEMBER_INCLUDE });
    return { target: updated, changed: true, from: target.role };
  });
  if (result.changed) await audit('MEMBER_ROLE_CHANGED', organizationId, actor, result.target, { from: result.from!, to: role }, req);
  return toView(result.target);
}

export async function setMemberStatus(organizationId: string, membershipId: string, status: MembershipStatus, actorMembership: OrganizationMembership, actor: Actor, req?: Req): Promise<MemberView> {
  const updated = await prisma.$transaction(async (tx) => {
    const target = await getMember(tx, organizationId, membershipId);
    assertCanManage(actorMembership, target);
    if (status === 'SUSPENDED') await assertNotLastOwner(tx, organizationId, target);
    return tx.organizationMembership.update({ where: { id: target.id }, data: { status }, include: MEMBER_INCLUDE });
  });
  await audit(status === 'SUSPENDED' ? 'MEMBER_SUSPENDED' : 'MEMBER_REACTIVATED', organizationId, actor, updated, { role: updated.role }, req);
  return toView(updated);
}

/** Removes the membership only. The person's account and their other organisations are unaffected; history keeps their name. */
export async function removeMember(organizationId: string, membershipId: string, actorMembership: OrganizationMembership, actor: Actor, req?: Req): Promise<void> {
  const removed = await prisma.$transaction(async (tx) => {
    const target = await getMember(tx, organizationId, membershipId);
    assertCanManage(actorMembership, target);
    await assertNotLastOwner(tx, organizationId, target);
    await tx.organizationMembership.delete({ where: { id: target.id } });
    return target;
  });
  await audit('MEMBER_REMOVED', organizationId, actor, removed, { email: removed.user.email, fullName: removed.user.fullName, role: removed.role }, req);
}

/**
 * Sets a new password and signs the person out everywhere — allowed ONLY for an account that belongs to
 * no other organisation and holds no platform role. Otherwise an administrator of one organisation could
 * take over an account that also controls a different organisation.
 */
export async function resetMemberPassword(organizationId: string, membershipId: string, password: string, actorMembership: OrganizationMembership, actor: Actor, req?: Req): Promise<void> {
  const target = await getMember(prisma, organizationId, membershipId);
  assertCanManage(actorMembership, target);
  // Other organisations' memberships are invisible under tenant RLS, so the database answers this one
  // question (account_managed_by_org); its users policy enforces the same rule on the update below.
  const [{ managed }] = await prisma.$queryRaw<{ managed: boolean }[]>`SELECT account_managed_by_org(${target.userId}, ${organizationId}) AS managed`;
  if (!managed) {
    throw new AppError('This account is also used outside this organization, so only its owner can change the password (via "Forgot password").', 409);
  }
  await prisma.$transaction([
    prisma.user.update({ where: { id: target.userId }, data: { passwordHash: await hashPassword(password) } }),
    prisma.session.deleteMany({ where: { userId: target.userId } }),
  ]);
  await audit('MEMBER_PASSWORD_RESET', organizationId, actor, target, {}, req);
}
