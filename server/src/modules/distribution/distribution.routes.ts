import { Router } from 'express';
import express from 'express';
import twilio from 'twilio';
import { z } from 'zod';
import { validateBody, validateQuery } from '../../middleware/validate';
import { asyncHandler } from '../../lib/asyncHandler';
import { actorFromRequest } from '../../lib/actor';
import { AppError } from '../../middleware/errorHandler';
import { prisma } from '../../lib/prisma';
import { envValue } from '../../lib/whatsapp';
import { channelStatusFor } from '../../lib/messaging/routing';
import { requireOrgPermission } from '../organizations/org.middleware';
import * as distribution from './distribution.service';
import { organizationResendWebhook, platformResendWebhook } from './resendWebhook';

const channel = z.enum(['SMS', 'WHATSAPP', 'EMAIL']);
const campaignSchema = z.object({
  audience: z.enum(['NOT_SENT', 'NOT_VOTED', 'SELECTED']),
  channels: z.array(channel).min(1).max(3),
  voterIds: z.array(z.string().min(1)).max(5000).optional(),
});
const recipientsQuery = z.object({
  status: z.enum(['QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

/** Mounted at /api/orgs/:orgId/elections/:electionId/distribution. Nothing here returns a token or a voting URL. */
const router = Router();
const view = requireOrgPermission('distribution.view');
const send = requireOrgPermission('distribution.send');

router.get('/channels', view, asyncHandler(async (req, res) => {
  res.json({ channels: await channelStatusFor(req.organization!.id) });
}));

router.post('/preview', view, validateBody(campaignSchema), asyncHandler(async (req, res) => {
  res.json(await distribution.previewCampaign(req.election!, req.body as distribution.CampaignInput));
}));

router.get('/campaigns', view, asyncHandler(async (req, res) => {
  res.json({ campaigns: await distribution.listCampaigns(req.election!.id) });
}));

router.post('/campaigns', send, validateBody(campaignSchema), asyncHandler(async (req, res) => {
  const campaign = await distribution.createCampaign(req.election!, req.body as distribution.CampaignInput, actorFromRequest(req), req);
  res.status(201).json({ campaign });
}));

router.get('/campaigns/:campaignId', view, validateQuery(recipientsQuery), asyncHandler(async (req, res) => {
  res.json(await distribution.getCampaign(req.election!.id, req.params.campaignId, req.query as unknown as z.infer<typeof recipientsQuery>));
}));

router.post('/campaigns/:campaignId/retry', send, asyncHandler(async (req, res) => {
  res.json(await distribution.retryFailed(req.election!, req.params.campaignId, actorFromRequest(req), req));
}));

router.post('/campaigns/:campaignId/cancel', send, asyncHandler(async (req, res) => {
  res.json(await distribution.cancelCampaign(req.election!.id, req.params.campaignId, actorFromRequest(req), req));
}));

export default router;

// ---------------------------------------------------------------------------
// Provider status webhooks, mounted at /api/webhooks (public, but signature-verified).
// ---------------------------------------------------------------------------

export const webhookRouter = Router();

const DELIVERED = new Set(['delivered', 'read']);

/**
 * Twilio message status callback (SMS and WhatsApp). Verified with X-Twilio-Signature against the exact
 * public URL Twilio was given (PUBLIC_SERVER_URL + path), using TWILIO_AUTH_TOKEN. Only updates a message
 * the platform itself sent (matched by its provider id); it can never create anything.
 */
webhookRouter.post('/twilio/status', express.urlencoded({ extended: false, limit: '20kb' }), asyncHandler(async (req, res) => {
  const authToken = envValue(process.env.TWILIO_AUTH_TOKEN);
  const publicUrl = envValue(process.env.PUBLIC_SERVER_URL);
  if (!authToken || !publicUrl) throw new AppError('Status callbacks are not configured.', 503);
  const signature = req.get('X-Twilio-Signature') ?? '';
  const url = `${publicUrl.replace(/\/$/, '')}${req.originalUrl}`;
  if (!twilio.validateRequest(authToken, signature, url, req.body as Record<string, string>)) throw new AppError('Invalid signature', 403);

  const { MessageSid, MessageStatus, ErrorCode } = req.body as Record<string, string | undefined>;
  if (!MessageSid || !MessageStatus) throw new AppError('Missing message status', 400);
  const status = MessageStatus.toLowerCase().slice(0, 40);
  const log = await prisma.messageLog.findUnique({ where: { providerSid: MessageSid }, select: { id: true, recipientId: true } });
  if (log) {
    await prisma.messageLog.update({ where: { id: log.id }, data: { status, ...(ErrorCode ? { errorCode: String(ErrorCode).slice(0, 20) } : {}) } });
    if (log.recipientId && DELIVERED.has(status)) {
      await prisma.distributionRecipient.updateMany({ where: { id: log.recipientId, deliveredAt: null }, data: { deliveredAt: new Date() } });
    }
  }
  // Unknown SIDs are acknowledged too, so Twilio does not keep retrying messages from elsewhere.
  res.status(204).send();
}));

// Resend delivery events (Svix-signed; see resendWebhook.ts).
webhookRouter.post('/resend', asyncHandler(platformResendWebhook));
webhookRouter.post('/resend/org/:organizationId', asyncHandler(organizationResendWebhook));
