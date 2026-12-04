import type { Request, Response } from 'express';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { openSecret } from '../../lib/secretBox';
import { envValue } from '../../lib/whatsapp';
import { verifyResendWebhook } from '../../lib/messaging/resend';

/**
 * Resend delivery events (docs/DECISIONS.md D-027), verified with Svix signatures over the raw body.
 *   POST /api/webhooks/resend                    the platform account (RESEND_WEBHOOK_SECRET)
 *   POST /api/webhooks/resend/org/:organizationId an organisation's own account (its stored secret)
 * A verified event can only update a message sent through that same account (and, for an
 * organisation's account, only that organisation's messages); it never creates anything.
 * Statuses only move forward: a late "sent" never overwrites "delivered".
 */
const STATUS_FOR_EVENT: Record<string, string> = {
  'email.sent': 'sent',
  'email.delivery_delayed': 'delayed',
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.failed': 'failed',
  'email.suppressed': 'suppressed',
  'email.complained': 'complained',
};
const RANK: Record<string, number> = { queued: 0, sent: 1, delayed: 2, delivered: 3, bounced: 4, failed: 4, suppressed: 4, complained: 5 };
const UNDELIVERABLE = new Set(['bounced', 'failed', 'suppressed']);

const HINT: Record<string, string> = {
  bounced: 'The email bounced. Check the voter’s email address, then retry.',
  suppressed: 'Resend did not send it: this address is on its suppression list (an earlier bounce or complaint).',
  failed: 'The email could not be sent. Check the address, then retry.',
};

function headersOf(req: Request) {
  return { id: req.get('svix-id') ?? undefined, timestamp: req.get('svix-timestamp') ?? undefined, signature: req.get('svix-signature') ?? undefined };
}

async function applyEvent(body: unknown, scope: { provider: 'resend' | 'resend-org'; organizationId?: string }) {
  const event = body as { type?: string; data?: { email_id?: string } };
  const status = event.type ? STATUS_FOR_EVENT[event.type] : undefined;
  const emailId = event.data?.email_id;
  if (!status || typeof emailId !== 'string') return; // other events are acknowledged and ignored

  const log = await prisma.messageLog.findFirst({
    where: { providerSid: emailId, provider: scope.provider, channel: 'EMAIL', ...(scope.organizationId ? { organizationId: scope.organizationId } : {}) },
    select: { id: true, status: true, recipientId: true, tokenId: true, voterId: true },
  });
  if (!log) return;
  if ((RANK[status] ?? 0) < (RANK[log.status ?? ''] ?? 0)) return;
  await prisma.messageLog.update({ where: { id: log.id }, data: { status, ...(UNDELIVERABLE.has(status) ? { errorCode: status } : {}) } });

  if (!log.recipientId) return;
  if (status === 'delivered') {
    await prisma.distributionRecipient.updateMany({ where: { id: log.recipientId, deliveredAt: null }, data: { deliveredAt: new Date() } });
    return;
  }
  if (!UNDELIVERABLE.has(status) || !log.tokenId) return;

  // If every channel this link went out on is now known undeliverable, nobody received it: void it
  // (as the worker does for a send no channel accepted) so the admin's "retry failed" sends a new one.
  const siblings = await prisma.messageLog.findMany({ where: { recipientId: log.recipientId, tokenId: log.tokenId }, select: { status: true } });
  if (!siblings.every((m) => UNDELIVERABLE.has(m.status ?? '') || m.status === 'failed')) return;
  await prisma.$transaction(async (tx) => {
    const revoked = await tx.votingToken.updateMany({ where: { id: log.tokenId!, status: 'ISSUED' }, data: { status: 'REVOKED', revokedAt: new Date() } });
    if (revoked.count === 1 && log.voterId) await tx.voter.updateMany({ where: { id: log.voterId, votingStatus: 'ISSUED' }, data: { votingStatus: 'REVOKED' } });
    await tx.distributionRecipient.updateMany({ where: { id: log.recipientId!, tokenId: log.tokenId, status: 'SENT' }, data: { status: 'FAILED', reason: HINT[status] } });
  });
}

export async function platformResendWebhook(req: Request, res: Response) {
  const secret = envValue(process.env.RESEND_WEBHOOK_SECRET);
  if (!secret) throw new AppError('Delivery events are not configured.', 503);
  if (!req.rawBody || !verifyResendWebhook(secret, headersOf(req), req.rawBody)) throw new AppError('Invalid signature', 401);
  await applyEvent(req.body, { provider: 'resend' });
  res.status(204).send();
}

export async function organizationResendWebhook(req: Request, res: Response) {
  const organizationId = req.params.organizationId;
  // Same answer for an unknown organisation, one without a secret, and a bad signature.
  const settings = /^[0-9a-f-]{36}$/i.test(organizationId) ? await prisma.organizationEmailSettings.findUnique({ where: { organizationId }, select: { mode: true, webhookSecretCiphertext: true } }) : null;
  const secret = settings?.mode === 'OWN_RESEND' ? openSecret(settings.webhookSecretCiphertext, organizationId) : null;
  if (!secret || !req.rawBody || !verifyResendWebhook(secret, headersOf(req), req.rawBody)) throw new AppError('Invalid signature', 401);
  await applyEvent(req.body, { provider: 'resend-org', organizationId });
  res.status(204).send();
}
