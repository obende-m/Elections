import type { DistributionAudience, DistributionKind, Election, Prisma, RecipientStatus, Voter } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { writeAuditLog } from '../../lib/audit';
import { dialableNumber } from '../../lib/phoneKey';
import { CHANNELS, maskDestination, maskEmail, maskPhone, type Channel } from '../../lib/messaging';
import { emailRouteFor, resolveProvider } from '../../lib/messaging/routing';
import type { Actor } from '../../lib/actor';

type Req = import('express').Request;

/**
 * Voter link distribution (Phase 7, D-007/D-008). Admins choose WHO and HOW; the worker
 * (distribution.worker.ts) creates each voter's credential at send time and hands it only to the provider.
 * Nothing in this module ever returns, stores or logs a raw token or voting URL. Contacts leave it masked.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SENDABLE_STATUSES: Election['status'][] = ['DRAFT', 'ACTIVE', 'PAUSED'];

/** Where a voter can be reached on one channel, or null. */
export function destinationFor(channel: Channel, voter: Pick<Voter, 'phone' | 'email'> & { phoneKey?: string | null }): string | null {
  if (channel === 'EMAIL') return voter.email && EMAIL_RE.test(voter.email) ? voter.email.trim() : null;
  return dialableNumber(voter);
}

export function assertCanDistribute(election: Election) {
  if (election.isLocked) throw new AppError('This election is locked. Unlock it before sending voting links.', 423);
  if (!SENDABLE_STATUSES.includes(election.status)) throw new AppError('Voting links can only be sent while the election is in draft, open or paused.', 409);
}

export function kindFor(audience: DistributionAudience): DistributionKind {
  return audience === 'NOT_VOTED' ? 'REMINDER' : 'INVITE';
}

const deliveredLog: Prisma.MessageLogWhereInput = { status: { notIn: ['failed', 'undelivered'] } };

/** Voters a campaign would consider, before per-voter eligibility. Always restricted to this election. */
function audienceWhere(electionId: string, audience: DistributionAudience, voterIds?: string[]): Prisma.VoterWhereInput {
  if (audience === 'SELECTED') return { electionId, id: { in: voterIds ?? [] } };
  if (audience === 'NOT_VOTED') return { electionId, isActive: true, votingStatus: { not: 'VOTED' } };
  // NOT_SENT: active non-voters whose current link (if any) has not gone out successfully.
  return { electionId, isActive: true, votingStatus: { not: 'VOTED' }, tokens: { none: { status: 'ISSUED', messageLogs: { some: deliveredLog } } } };
}

interface Plan {
  voter: Voter;
  status: RecipientStatus;
  reason: string | null;
}

/** Decides, per voter, whether a send to them can happen and why not. Pure: used by preview and create. */
async function plan(election: Election, audience: DistributionAudience, channels: Channel[], voterIds?: string[]): Promise<Plan[]> {
  const voters = await prisma.voter.findMany({ where: audienceWhere(election.id, audience, voterIds), orderBy: { fullName: 'asc' } });
  const busy = new Set(
    (
      await prisma.distributionRecipient.findMany({
        where: { electionId: election.id, status: { in: ['QUEUED', 'SENDING'] }, campaign: { status: 'ACTIVE' } },
        select: { voterId: true },
      })
    ).map((r) => r.voterId)
  );
  return voters.map((voter) => {
    if (!voter.isActive) return { voter, status: 'SKIPPED' as const, reason: 'Voter is inactive' };
    if (voter.votingStatus === 'VOTED') return { voter, status: 'SKIPPED' as const, reason: 'Already voted' };
    if (busy.has(voter.id)) return { voter, status: 'SKIPPED' as const, reason: 'Already queued in another send' };
    const reachable = channels.filter((c) => destinationFor(c, voter));
    if (reachable.length === 0) {
      return { voter, status: 'SKIPPED' as const, reason: channels.length === 1 && channels[0] === 'EMAIL' ? 'No email address' : channels.includes('EMAIL') ? 'No phone number or email address' : 'No usable phone number' };
    }
    return { voter, status: 'QUEUED' as const, reason: null };
  });
}

export interface CampaignInput {
  audience: DistributionAudience;
  channels: Channel[];
  voterIds?: string[];
}

async function checkChannels(channels: Channel[], organizationId: string) {
  const unique = [...new Set(channels)];
  if (unique.length === 0) throw new AppError('Choose at least one channel.', 400);
  const unavailable: Channel[] = [];
  for (const c of unique) if (!(await resolveProvider(c, organizationId))) unavailable.push(c);
  if (unavailable.length > 0) {
    const emailProblem = unavailable.includes('EMAIL') ? (await emailRouteFor(organizationId)).problem : null;
    throw new AppError(`Not set up yet: ${unavailable.join(', ')}.${emailProblem ? ` ${emailProblem}` : ''} Choose another channel, or see Organisation profile > Email.`, 409);
  }
  return unique;
}

/** What a send would do, without doing it. */
export async function previewCampaign(election: Election, input: CampaignInput) {
  const channels = [...new Set(input.channels)];
  const plans = await plan(election, input.audience, channels, input.voterIds);
  const skipped: Record<string, number> = {};
  for (const p of plans) if (p.status === 'SKIPPED') skipped[p.reason!] = (skipped[p.reason!] ?? 0) + 1;
  return {
    kind: kindFor(input.audience),
    considered: plans.length,
    willSend: plans.filter((p) => p.status === 'QUEUED').length,
    skipped,
    byChannel: Object.fromEntries(channels.map((c) => [c, plans.filter((p) => p.status === 'QUEUED' && destinationFor(c, p.voter)).length])),
    email: channels.includes('EMAIL') ? await emailBudget(election.organizationId) : null,
  };
}

/** Who email comes from, and how much of today's allowance is left (when the account's limit is known). */
async function emailBudget(organizationId: string) {
  const route = await emailRouteFor(organizationId);
  const cap = route.provider?.capacity ? await route.provider.capacity() : null;
  return {
    available: Boolean(route.provider),
    sender: route.provider?.sender ?? null,
    mode: route.mode,
    problem: route.problem,
    remainingToday: cap?.remainingToday ?? null,
    pausedUntil: cap?.blockedUntil ?? null,
  };
}

export async function createCampaign(election: Election, input: CampaignInput, actor: Actor, req?: Req) {
  assertCanDistribute(election);
  const channels = await checkChannels(input.channels, election.organizationId);
  if (input.audience === 'SELECTED' && !(input.voterIds?.length)) throw new AppError('Choose at least one voter.', 400);
  const plans = await plan(election, input.audience, channels, input.voterIds);
  if (plans.length === 0) throw new AppError('Nobody matches this choice.', 409);

  const campaign = await prisma.$transaction(async (tx) => {
    const c = await tx.distributionCampaign.create({
      data: {
        electionId: election.id,
        organizationId: election.organizationId,
        kind: kindFor(input.audience),
        audience: input.audience,
        channels,
        createdById: actor.id,
        createdByName: actor.fullName,
      },
    });
    await tx.distributionRecipient.createMany({
      data: plans.map((p) => ({ campaignId: c.id, electionId: election.id, organizationId: election.organizationId, voterId: p.voter.id, status: p.status, reason: p.reason })),
    });
    if (plans.every((p) => p.status === 'SKIPPED')) {
      return tx.distributionCampaign.update({ where: { id: c.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
    }
    return c;
  });

  await writeAuditLog({
    action: 'DISTRIBUTION_CAMPAIGN_CREATED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'DISTRIBUTION_CAMPAIGN',
    targetId: campaign.id,
    electionId: election.id,
    metadata: { kind: campaign.kind, audience: input.audience, channels, queued: plans.filter((p) => p.status === 'QUEUED').length, skipped: plans.filter((p) => p.status === 'SKIPPED').length },
    req,
  });
  return campaign;
}

async function totalsFor(campaignIds: string[]) {
  const rows = await prisma.distributionRecipient.groupBy({ by: ['campaignId', 'status'], where: { campaignId: { in: campaignIds } }, _count: { _all: true } });
  const delivered = await prisma.distributionRecipient.groupBy({ by: ['campaignId'], where: { campaignId: { in: campaignIds }, deliveredAt: { not: null } }, _count: { _all: true } });
  const out = new Map<string, Record<string, number>>();
  for (const id of campaignIds) out.set(id, { total: 0, QUEUED: 0, SENDING: 0, SENT: 0, FAILED: 0, SKIPPED: 0, DELIVERED: 0 });
  for (const r of rows) {
    const t = out.get(r.campaignId)!;
    t[r.status] = r._count._all;
    t.total += r._count._all;
  }
  for (const d of delivered) out.get(d.campaignId)!.DELIVERED = d._count._all;
  return out;
}

export async function listCampaigns(electionId: string) {
  const campaigns = await prisma.distributionCampaign.findMany({ where: { electionId }, orderBy: { createdAt: 'desc' } });
  const totals = await totalsFor(campaigns.map((c) => c.id));
  return campaigns.map((c) => ({ ...c, totals: totals.get(c.id)! }));
}

export async function getCampaign(electionId: string, campaignId: string, query: { status?: RecipientStatus; page: number; pageSize: number }) {
  const campaign = await prisma.distributionCampaign.findFirst({ where: { id: campaignId, electionId } });
  if (!campaign) throw new AppError('Send not found', 404);
  const where: Prisma.DistributionRecipientWhereInput = { campaignId, ...(query.status ? { status: query.status } : {}) };
  const [total, recipients, totals] = await Promise.all([
    prisma.distributionRecipient.count({ where }),
    prisma.distributionRecipient.findMany({
      where,
      orderBy: [{ voter: { fullName: 'asc' } }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        voter: { select: { fullName: true, membershipNumber: true, phone: true, phoneKey: true, email: true, votingStatus: true } },
        messageLogs: { orderBy: { createdAt: 'asc' }, select: { channel: true, status: true, provider: true, toNumber: true, errorCode: true, createdAt: true, updatedAt: true } },
      },
    }),
    totalsFor([campaignId]),
  ]);
  return {
    campaign: { ...campaign, totals: totals.get(campaignId)! },
    recipients: recipients.map((r) => ({
      id: r.id,
      voterId: r.voterId,
      fullName: r.voter.fullName,
      membershipNumber: r.voter.membershipNumber,
      phone: maskPhone(dialableNumber(r.voter) ?? r.voter.phone),
      email: maskEmail(r.voter.email),
      hasVoted: r.voter.votingStatus === 'VOTED',
      status: r.status,
      reason: r.reason,
      attempts: r.attempts,
      lastAttemptAt: r.lastAttemptAt,
      deliveredAt: r.deliveredAt,
      messages: r.messageLogs.map((m) => ({ channel: m.channel, status: m.status, provider: m.provider, to: maskDestination(m.channel, m.toNumber), errorCode: m.errorCode, sentAt: m.createdAt, updatedAt: m.updatedAt })),
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** Puts every FAILED recipient of a campaign back in the queue. A retry issues a fresh link (the failed one was never delivered). */
export async function retryFailed(election: Election, campaignId: string, actor: Actor, req?: Req) {
  assertCanDistribute(election);
  const campaign = await prisma.distributionCampaign.findFirst({ where: { id: campaignId, electionId: election.id } });
  if (!campaign) throw new AppError('Send not found', 404);
  if (campaign.status === 'CANCELLED') throw new AppError('This send was cancelled.', 409);
  await checkChannels(campaign.channels as Channel[], election.organizationId);
  const { count } = await prisma.$transaction(async (tx) => {
    const r = await tx.distributionRecipient.updateMany({ where: { campaignId, status: 'FAILED' }, data: { status: 'QUEUED', reason: null, claimedAt: null, notBefore: null } });
    if (r.count > 0) await tx.distributionCampaign.update({ where: { id: campaignId }, data: { status: 'ACTIVE', completedAt: null } });
    return r;
  });
  await writeAuditLog({ action: 'DISTRIBUTION_RETRY_REQUESTED', actorId: actor.id, actorRole: actor.role, actorName: actor.fullName, targetType: 'DISTRIBUTION_CAMPAIGN', targetId: campaignId, electionId: election.id, metadata: { requeued: count }, req });
  return { requeued: count };
}

/** Stops a send: recipients not yet attempted are skipped. Messages already handed to a provider are not recalled. */
export async function cancelCampaign(electionId: string, campaignId: string, actor: Actor, req?: Req) {
  const campaign = await prisma.distributionCampaign.findFirst({ where: { id: campaignId, electionId } });
  if (!campaign) throw new AppError('Send not found', 404);
  if (campaign.status !== 'ACTIVE') throw new AppError('This send is not in progress.', 409);
  const { count } = await prisma.$transaction(async (tx) => {
    const r = await tx.distributionRecipient.updateMany({ where: { campaignId, status: 'QUEUED' }, data: { status: 'SKIPPED', reason: 'Send cancelled' } });
    await tx.distributionCampaign.update({ where: { id: campaignId }, data: { status: 'CANCELLED', completedAt: new Date() } });
    return r;
  });
  await writeAuditLog({ action: 'DISTRIBUTION_CAMPAIGN_CANCELLED', actorId: actor.id, actorRole: actor.role, actorName: actor.fullName, targetType: 'DISTRIBUTION_CAMPAIGN', targetId: campaignId, electionId, metadata: { notSent: count }, req });
  return { notSent: count };
}

export { CHANNELS };
