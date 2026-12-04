import type { OrgRole, OrganizationInvitation, OrganizationMembership, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { hashPassword, verifyPassword } from '../../lib/password';
import { generateOpaqueToken, hashToken } from '../../lib/tokens';
import { writeAuditLog } from '../../lib/audit';
import { canManageRole } from '../../lib/permissions';
import { emailAvailable, invitationEmail, sendAccountEmail, ROLE_LABEL } from '../../lib/accountEmail';
import { maskEmail } from '../../lib/messaging';
import type { Actor } from '../../lib/actor';

type Req = import('express').Request;

/**
 * Email invitations (Phases 4/5). The link's secret is generated here, emailed, and then forgotten: only
 * its SHA-256 is stored and the inviter never sees it, the same rule as voting links (D-007).
 * Accepting creates the membership with the invited role:
 * - a new person creates their account;
 * - someone who already has an account proves it with that account's current password, so possession
 *   of an emailed link alone can never attach a stranger's account (the registration rule, D-020).
 */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESEND_COOLDOWN_MS = 60 * 1000;
export const MAX_SENDS = 5;

export type InvitationState = 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';

export interface InvitationView {
  id: string;
  email: string;
  role: OrgRole;
  status: InvitationState;
  expiresAt: Date;
  invitedByName: string | null;
  sendCount: number;
  lastSentAt: Date;
  acceptedAt: Date | null;
  createdAt: Date;
}

const stateOf = (i: OrganizationInvitation): InvitationState => (i.status === 'PENDING' && i.expiresAt <= new Date() ? 'EXPIRED' : i.status);

function toView(i: OrganizationInvitation & { invitedBy?: { fullName: string } | null }): InvitationView {
  return {
    id: i.id,
    email: i.email,
    role: i.role,
    status: stateOf(i),
    expiresAt: i.expiresAt,
    invitedByName: i.invitedBy?.fullName ?? null,
    sendCount: i.sendCount,
    lastSentAt: i.lastSentAt,
    acceptedAt: i.acceptedAt,
    createdAt: i.createdAt,
  };
}

function audit(action: string, organizationId: string, actor: Partial<Actor> | null, invitation: { id: string }, metadata: Prisma.InputJsonValue, req?: Req) {
  return writeAuditLog({ action, actorId: actor?.id, actorRole: actor?.role, actorName: actor?.fullName, targetType: 'INVITATION', targetId: invitation.id, organizationId, metadata, req });
}

function requireEmail() {
  if (!emailAvailable()) {
    throw new AppError('Email is not set up on this server, so invitations cannot be sent. Add the member with an initial password instead.', 503, 'EMAIL_NOT_CONFIGURED');
  }
}

/** Pending invitations first, then the 20 most recent others. */
export async function listInvitations(organizationId: string): Promise<{ invitations: InvitationView[]; emailAvailable: boolean }> {
  const rows = await prisma.organizationInvitation.findMany({
    where: { organizationId },
    include: { invitedBy: { select: { fullName: true } } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  const views = rows.map(toView);
  const pending = views.filter((v) => v.status === 'PENDING');
  const others = views.filter((v) => v.status !== 'PENDING').slice(0, 20);
  return { invitations: [...pending, ...others], emailAvailable: emailAvailable() };
}

async function deliver(invitation: OrganizationInvitation, token: string, organizationName: string, inviterName: string) {
  try {
    await sendAccountEmail(invitation.email, invitationEmail({ organizationName, inviterName, role: invitation.role, token, expiresAt: invitation.expiresAt }));
  } catch {
    // The provider's message is not passed on: it could echo the email content, which holds the link.
    throw new AppError('The invitation email could not be sent. Check the address and try again.', 502, 'EMAIL_SEND_FAILED');
  }
}

export async function createInvitation(
  organization: { id: string; name: string },
  input: { email: string; role: OrgRole },
  actorMembership: OrganizationMembership,
  actor: Actor,
  req?: Req
): Promise<InvitationView> {
  if (!canManageRole(actorMembership.role, input.role)) throw new AppError('You cannot assign this role.', 403);
  requireEmail();
  const email = input.email.trim().toLowerCase();

  const existingUser = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } });
  if (existingUser && (await prisma.organizationMembership.findUnique({ where: { userId_organizationId: { userId: existingUser.id, organizationId: organization.id } } }))) {
    throw new AppError('This person is already a member of this organization.', 409);
  }

  const token = generateOpaqueToken(32);
  const invitation = await prisma.$transaction(async (tx) => {
    const pending = await tx.organizationInvitation.findFirst({ where: { organizationId: organization.id, email, status: 'PENDING' } });
    if (pending && pending.expiresAt > new Date()) throw new AppError('This person already has a pending invitation. Resend it instead.', 409);
    if (pending) await tx.organizationInvitation.update({ where: { id: pending.id }, data: { status: 'REVOKED', revokedAt: new Date() } });
    return tx.organizationInvitation.create({
      data: { organizationId: organization.id, email, role: input.role, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + INVITATION_TTL_MS), invitedById: actor.id },
    });
  });

  try {
    await deliver(invitation, token, organization.name, actor.fullName);
  } catch (err) {
    // Never leave an invitation nobody received; the inviter can simply try again.
    await prisma.organizationInvitation.delete({ where: { id: invitation.id } });
    await audit('MEMBER_INVITATION_SEND_FAILED', organization.id, actor, invitation, { email: maskEmail(email), role: input.role }, req);
    throw err;
  }
  await audit('MEMBER_INVITED', organization.id, actor, invitation, { email, role: input.role }, req);
  return toView({ ...invitation, invitedBy: { fullName: actor.fullName } });
}

async function getPending(organizationId: string, id: string, actorMembership: OrganizationMembership) {
  const invitation = await prisma.organizationInvitation.findFirst({ where: { id, organizationId } });
  if (!invitation) throw new AppError('Invitation not found', 404);
  if (!canManageRole(actorMembership.role, invitation.role)) throw new AppError('You cannot manage invitations for this role.', 403);
  if (invitation.status !== 'PENDING') throw new AppError(`This invitation was already ${invitation.status === 'ACCEPTED' ? 'accepted' : 'revoked'}.`, 409);
  return invitation;
}

/** Sends a new link (the old one stops working) and restarts the expiry. */
export async function resendInvitation(organization: { id: string; name: string }, id: string, actorMembership: OrganizationMembership, actor: Actor, req?: Req): Promise<InvitationView> {
  requireEmail();
  const invitation = await getPending(organization.id, id, actorMembership);
  if (invitation.sendCount >= MAX_SENDS) throw new AppError(`This invitation was already sent ${MAX_SENDS} times. Revoke it and invite again if needed.`, 429);
  if (Date.now() - invitation.lastSentAt.getTime() < RESEND_COOLDOWN_MS) throw new AppError('Please wait a minute before sending this invitation again.', 429);

  const token = generateOpaqueToken(32);
  const previous = { tokenHash: invitation.tokenHash, expiresAt: invitation.expiresAt, sendCount: invitation.sendCount, lastSentAt: invitation.lastSentAt };
  const updated = await prisma.organizationInvitation.update({
    where: { id: invitation.id },
    data: { tokenHash: hashToken(token), expiresAt: new Date(Date.now() + INVITATION_TTL_MS), sendCount: { increment: 1 }, lastSentAt: new Date() },
  });
  try {
    await deliver(updated, token, organization.name, actor.fullName);
  } catch (err) {
    // The new link never arrived: put the invitation back exactly as it was (its old link still works).
    await prisma.organizationInvitation.update({ where: { id: invitation.id }, data: previous });
    throw err;
  }
  await audit('MEMBER_INVITATION_RESENT', organization.id, actor, updated, { email: updated.email, role: updated.role }, req);
  return toView(updated);
}

export async function revokeInvitation(organizationId: string, id: string, actorMembership: OrganizationMembership, actor: Actor, req?: Req): Promise<InvitationView> {
  const invitation = await getPending(organizationId, id, actorMembership);
  const updated = await prisma.organizationInvitation.update({ where: { id: invitation.id }, data: { status: 'REVOKED', revokedAt: new Date() } });
  await audit('MEMBER_INVITATION_REVOKED', organizationId, actor, updated, { email: updated.email, role: updated.role }, req);
  return toView(updated);
}

// ---- Public: the invitee, holding the emailed link ------------------------------------------------------

const NOT_VALID = 'This invitation link is not valid. Ask the organisation to send a new one.';

async function findUsable(token: string) {
  const invitation = await prisma.organizationInvitation.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { organization: { select: { id: true, name: true, logoUrl: true, status: true } } },
  });
  if (!invitation) throw new AppError(NOT_VALID, 404);
  if (invitation.status === 'ACCEPTED') throw new AppError('This invitation has already been used. Sign in instead.', 410, 'INVITATION_USED');
  if (invitation.status === 'REVOKED') throw new AppError('This invitation was withdrawn. Ask the organisation to send a new one.', 410);
  if (invitation.expiresAt <= new Date()) throw new AppError('This invitation has expired. Ask the organisation to send a new one.', 410);
  if (invitation.organization.status !== 'ACTIVE') throw new AppError('This organisation is not active at the moment.', 409);
  return invitation;
}

export async function previewInvitation(token: string) {
  const invitation = await findUsable(token);
  const account = await prisma.user.findFirst({ where: { email: { equals: invitation.email, mode: 'insensitive' } }, select: { isActive: true } });
  return {
    organization: { name: invitation.organization.name, logoUrl: invitation.organization.logoUrl },
    role: invitation.role,
    roleLabel: ROLE_LABEL[invitation.role],
    // The link was sent to this address, so showing it to the link's holder reveals nothing new.
    email: invitation.email,
    accountExists: Boolean(account),
    expiresAt: invitation.expiresAt,
  };
}

export async function acceptInvitation(token: string, input: { fullName?: string; password: string }, req?: Req): Promise<{ email: string; organizationName: string }> {
  const invitation = await findUsable(token);
  const account = await prisma.user.findFirst({ where: { email: { equals: invitation.email, mode: 'insensitive' } } });

  if (account) {
    // Checked before the transaction: argon2 is deliberately slow and must not hold row locks.
    const ok = account.isActive && (await verifyPassword(account.passwordHash, input.password).catch(() => false));
    if (!ok) {
      await audit('MEMBER_INVITATION_ACCEPT_FAILED', invitation.organizationId, null, invitation, { reason: 'WRONG_PASSWORD' }, req);
      // 403, not 401: this is not about the browser's session (a 401 signs the app out), only this check.
      throw new AppError('That is not the password of the existing account for this email. Use "Forgot password" if you need to reset it.', 403, 'WRONG_PASSWORD');
    }
  } else if (!input.fullName?.trim()) {
    throw new AppError('Full name is required to create your account.', 400);
  } else if (input.password.length < 12) {
    throw new AppError('Password must be at least 12 characters long', 400);
  }
  const passwordHash = account ? null : await hashPassword(input.password);

  const membership = await prisma.$transaction(async (tx) => {
    // Claim the invitation atomically: of two simultaneous acceptances, only one gets count = 1.
    const claimed = await tx.organizationInvitation.updateMany({
      where: { id: invitation.id, status: 'PENDING', tokenHash: hashToken(token), expiresAt: { gt: new Date() } },
      data: { status: 'ACCEPTED', acceptedAt: new Date() },
    });
    if (claimed.count !== 1) throw new AppError('This invitation has already been used. Sign in instead.', 410, 'INVITATION_USED');

    const userId = account?.id ?? (await tx.user.create({ data: { email: invitation.email, fullName: input.fullName!.trim(), passwordHash: passwordHash! } })).id;
    if (await tx.organizationMembership.findUnique({ where: { userId_organizationId: { userId, organizationId: invitation.organizationId } } })) {
      throw new AppError('You are already a member of this organization. Sign in instead.', 409);
    }
    await tx.organizationInvitation.update({ where: { id: invitation.id }, data: { acceptedById: userId } });
    return tx.organizationMembership.create({ data: { organizationId: invitation.organizationId, userId, role: invitation.role, createdById: invitation.invitedById } });
  });

  await audit(
    'MEMBER_INVITATION_ACCEPTED',
    invitation.organizationId,
    { id: membership.userId, role: invitation.role, fullName: account?.fullName ?? input.fullName!.trim() },
    invitation,
    { email: invitation.email, role: invitation.role, createdAccount: !account, membershipId: membership.id },
    req
  );
  return { email: invitation.email, organizationName: invitation.organization.name };
}
