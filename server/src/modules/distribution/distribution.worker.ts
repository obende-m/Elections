import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { runOutsideTenant } from '../../lib/tenantContext';
import { writeAuditLog } from '../../lib/audit';
import { readElectionSettings } from '../../lib/electionSettings';
import { ProviderError, scrub, type Channel, type MessagingProvider } from '../../lib/messaging';
import { resolveProvider } from '../../lib/messaging/routing';
import { lockVoterRow, rotateCredential, votingLinkFor, ALREADY_VOTED_MESSAGE } from '../voters/voter.service';
import { AppError } from '../../middleware/errorHandler';
import { destinationFor } from './distribution.service';
import { providerErrorHint } from './errorHints';

/**
 * The distribution worker (D-008): a Postgres-backed queue processed in-process. For each claimed recipient:
 *   1. under the voter's row lock, re-check eligibility and rotate the credential (revoke + mint, hash-only);
 *   2. hand the raw link to each channel's provider (it exists only in this function's memory);
 *   3. record one MessageLog per channel (masked in APIs, never the content);
 *   4. if no channel accepted the message, revoke the new link at once: it was never delivered.
 * Before step 1, each channel's account is asked whether it may send now (daily email limits). A voter
 * whose channels are all out of allowance waits (notBefore) with their current link untouched, instead
 * of being failed; an account that reports its quota exhausted mid-send is handled the same way.
 * A recipient claimed but never finished (crash) is reclaimed after CLAIM_TIMEOUT_MS; its retry rotates
 * again, so at most one live link ever exists for a voter (also enforced by a unique index).
 */

const CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
const BATCH = 25;

async function claim(limit: number): Promise<string[]> {
  const staleBefore = new Date(Date.now() - CLAIM_TIMEOUT_MS);
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE distribution_recipients SET status = 'SENDING', "claimedAt" = NOW(), attempts = attempts + 1, "lastAttemptAt" = NOW()
    WHERE id IN (
      SELECT r.id FROM distribution_recipients r
      JOIN distribution_campaigns c ON c.id = r."campaignId"
      WHERE c.status = 'ACTIVE'
        AND ((r.status = 'QUEUED' AND (r."notBefore" IS NULL OR r."notBefore" <= NOW())) OR (r.status = 'SENDING' AND r."claimedAt" < ${staleBefore}))
      ORDER BY r."claimedAt" NULLS FIRST, r.id
      LIMIT ${limit}
      FOR UPDATE OF r SKIP LOCKED
    )
    RETURNING id`;
  return rows.map((r) => r.id);
}

type Outcome = { status: 'SENT' | 'FAILED' | 'SKIPPED'; reason: string | null };

/** Provider codes meaning "this account may not send more right now", not "this message is bad". */
const QUOTA_CODES = new Set(['daily_quota_exceeded', 'monthly_quota_exceeded']);

async function sendToRecipient(recipientId: string): Promise<Outcome> {
  const recipient = await prisma.distributionRecipient.findUniqueOrThrow({
    where: { id: recipientId },
    include: { campaign: true, voter: true },
  });
  const { campaign } = recipient;
  const election = await prisma.election.findUniqueOrThrow({ where: { id: recipient.electionId }, include: { organization: { select: { name: true, timezone: true, status: true } } } });

  const finish = async (o: Outcome, tokenId?: string | null) => {
    await prisma.distributionRecipient.update({ where: { id: recipientId }, data: { status: o.status, reason: o.reason, notBefore: null, ...(tokenId !== undefined ? { tokenId } : {}) } });
    return o;
  };
  // Back in the queue until the account can send again; the voter's existing link is not touched.
  const defer = async (until: Date, reason: string, tokenId?: string | null) => {
    await prisma.distributionRecipient.update({ where: { id: recipientId }, data: { status: 'QUEUED', notBefore: until, reason: reason.slice(0, 300), claimedAt: null, ...(tokenId !== undefined ? { tokenId } : {}) } });
    return { status: 'SKIPPED' as const, reason };
  };

  // Re-check everything at send time: the voter may have voted, been deactivated, or the election closed.
  if (election.organization.status !== 'ACTIVE') return finish({ status: 'SKIPPED', reason: 'Organization is not active' });
  if (election.isLocked || !['DRAFT', 'ACTIVE', 'PAUSED'].includes(election.status)) return finish({ status: 'SKIPPED', reason: 'Election is no longer accepting voters' });
  if (!recipient.voter.isActive) return finish({ status: 'SKIPPED', reason: 'Voter is inactive' });
  const reachable = (campaign.channels as Channel[]).filter((c) => destinationFor(c, recipient.voter));
  if (reachable.length === 0) return finish({ status: 'SKIPPED', reason: 'No contact for the chosen channels' });

  // Which accounts may send right now. Checked before a link is created, so a voter who cannot be
  // reached today keeps the link they already have.
  const providers = new Map<Channel, MessagingProvider | null>();
  const waiting: { channel: Channel; until: Date; reason: string }[] = [];
  for (const channel of reachable) {
    const provider = await resolveProvider(channel, recipient.organizationId);
    const cap = provider?.capacity ? await provider.capacity() : null;
    if (cap?.blockedUntil) waiting.push({ channel, until: cap.blockedUntil, reason: cap.reason ?? 'Sending limit reached' });
    else providers.set(channel, provider);
  }
  const channels = reachable.filter((c) => providers.has(c));
  if (channels.length === 0) {
    const first = waiting.reduce((a, b) => (b.until < a.until ? b : a));
    return defer(first.until, first.reason);
  }
  const notNow = waiting.length ? `${waiting.map((w) => w.channel).join(', ')} not sent: ${waiting[0].reason}` : null;

  let minted: { tokenId: string; rawToken: string };
  try {
    minted = await prisma.$transaction(async (tx) => {
      await lockVoterRow(tx, recipient.voterId);
      const { token, rawToken } = await rotateCredential(tx, recipient.voter, campaign.createdById);
      return { tokenId: token.id, rawToken };
    }, { maxWait: 20000, timeout: 20000 });
  } catch (err) {
    if (err instanceof AppError && err.message === ALREADY_VOTED_MESSAGE) return finish({ status: 'SKIPPED', reason: 'Already voted' });
    throw err;
  }

  const settings = readElectionSettings(election.settings);
  const votingLink = votingLinkFor(minted.rawToken);
  const details = {
    kind: campaign.kind,
    fullName: recipient.voter.fullName,
    electionTitle: election.title,
    endTime: election.endTime,
    rawToken: minted.rawToken,
    votingLink,
    organizationName: election.organization.name,
    shortName: settings.receiptPrefix,
    timeZone: election.organization.timezone,
  };

  const delivered: Channel[] = [];
  const failed: { channel: Channel; code: string | null }[] = [];
  for (const channel of channels) {
    const to = destinationFor(channel, recipient.voter)!;
    const provider = providers.get(channel) ?? null;
    const base = {
      electionId: recipient.electionId,
      organizationId: recipient.organizationId,
      voterId: recipient.voterId,
      tokenId: minted.tokenId,
      recipientId,
      channel,
      toNumber: to,
      sentById: campaign.createdById,
    };
    if (!provider) {
      failed.push({ channel, code: 'NOT_CONFIGURED' });
      await prisma.messageLog.create({ data: { ...base, status: 'failed', errorCode: 'NOT_CONFIGURED', errorMessage: 'Channel is not set up on this platform' } });
      continue;
    }
    try {
      const result = await provider.send(to, { ...details, idempotencyKey: `voting-link-${minted.tokenId}-${channel}` });
      await prisma.messageLog.create({ data: { ...base, provider: provider.name, providerSid: result.providerMessageId, status: result.status } });
      delivered.push(channel);
    } catch (err) {
      const code = err instanceof ProviderError ? err.code : null;
      const message = scrub(err instanceof Error ? err.message : 'Unknown provider error', minted.rawToken, votingLink);
      failed.push({ channel, code });
      await prisma.messageLog.create({ data: { ...base, provider: provider.name, status: 'failed', errorCode: code, errorMessage: message } });
    }
  }

  if (delivered.length === 0) {
    // Never delivered anywhere: void it now, so an undelivered link can never be used.
    await prisma.$transaction(async (tx) => {
      await tx.votingToken.updateMany({ where: { id: minted.tokenId, status: 'ISSUED' }, data: { status: 'REVOKED', revokedAt: new Date() } });
      await tx.voter.update({ where: { id: recipient.voterId }, data: { votingStatus: 'REVOKED' } });
    });
  }

  await writeAuditLog({
    action: delivered.length > 0 ? 'VOTING_LINK_SENT' : 'VOTING_LINK_SEND_FAILED',
    actorId: campaign.createdById ?? undefined,
    actorRole: 'DISTRIBUTION',
    actorName: campaign.createdByName ?? 'Distribution',
    targetType: 'VOTER',
    targetId: recipient.voterId,
    electionId: recipient.electionId,
    metadata: { campaignId: campaign.id, tokenId: minted.tokenId, kind: campaign.kind, sent: delivered, failed: failed.map((f) => ({ channel: f.channel, code: f.code })) },
  });

  if (delivered.length > 0) {
    const notes = [failed.length ? `Not sent by ${failed.map((f) => f.channel).join(', ')}` : null, notNow].filter(Boolean).join('. ');
    return finish({ status: 'SENT', reason: notes || null }, minted.tokenId);
  }
  // Every channel refused only because its account is out of allowance: wait, do not fail the voter.
  if (failed.length > 0 && failed.every((f) => f.code && QUOTA_CODES.has(f.code))) {
    const until = (await Promise.all(failed.map(async (f) => (await providers.get(f.channel)?.capacity?.())?.blockedUntil ?? null))).find(Boolean) ?? new Date(Date.now() + 60 * 60 * 1000);
    return defer(until, 'The email account reached its sending limit; this voter will be sent to automatically when it resets.', minted.tokenId);
  }
  const first = failed[0];
  return finish({ status: 'FAILED', reason: first ? providerErrorHint(first.channel, first.code === 'NOT_CONFIGURED' ? null : first.code).slice(0, 300) : 'Not sent' }, minted.tokenId);
}

async function completeFinishedCampaigns(): Promise<void> {
  await prisma.$executeRaw`
    UPDATE distribution_campaigns c SET status = 'COMPLETED', "completedAt" = NOW()
    WHERE c.status = 'ACTIVE' AND NOT EXISTS (
      SELECT 1 FROM distribution_recipients r WHERE r."campaignId" = c.id AND r.status IN ('QUEUED', 'SENDING')
    )`;
}

/** Processes one batch. Returns how many recipients were handled. Safe to run concurrently (SKIP LOCKED). */
export async function processDistributionQueue(limit = BATCH): Promise<number> {
  const ids = await claim(limit);
  for (const id of ids) {
    try {
      await sendToRecipient(id);
    } catch (err) {
      // Leave it SENDING: it is reclaimed after the timeout. Log without any message content.
      console.error('[Distribution] recipient failed unexpectedly:', err instanceof Prisma.PrismaClientKnownRequestError ? err.code : err instanceof Error ? err.message : err);
    }
  }
  await completeFinishedCampaigns();
  return ids.length;
}

/** Drains the queue (tests, or a manual trigger). */
export async function drainDistributionQueue(): Promise<number> {
  let total = 0;
  for (let n = await processDistributionQueue(); n > 0; n = await processDistributionQueue()) total += n;
  return total;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/** Starts the in-process worker (not in tests). One tick at a time; ticks overlap-proofed. */
export function startDistributionWorker(intervalMs = 3000): void {
  if (timer) return;
  // The queue spans every organisation, so the worker never runs inside a request's tenant scope.
  timer = runOutsideTenant(() => setInterval(async () => {
    if (running) return;
    running = true;
    try {
      while ((await processDistributionQueue()) > 0) {
        /* keep draining while there is work */
      }
    } catch (err) {
      console.error('[Distribution] worker tick failed:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  }, intervalMs));
  timer.unref();
}
