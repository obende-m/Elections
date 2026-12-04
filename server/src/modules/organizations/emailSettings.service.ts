import type { Organization, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { writeAuditLog } from '../../lib/audit';
import { openSecret, sealSecret, secretHint } from '../../lib/secretBox';
import { addressOf, platformResendAccount, scrub } from '../../lib/messaging';
import { emailRouteFor, invalidateEmailRoute, loadEmailSettings } from '../../lib/messaging/routing';
import type { Actor } from '../../lib/actor';
import type { EmailSettingsInput } from './emailSettings.validation';

type Req = import('express').Request;

/**
 * An organisation's email sending for voting links (docs/DECISIONS.md D-027). The API key and webhook
 * secret are write-only: they are stored encrypted and only a short hint ("re_…AbCd") is ever returned.
 */
export const TEST_COOLDOWN_MS = 30_000;

function webhookUrl(organizationId: string): string | null {
  const base = process.env.PUBLIC_SERVER_URL?.trim();
  return base ? `${base.replace(/\/+$/, '')}/api/webhooks/resend/org/${organizationId}` : null;
}

export async function getEmailSettings(org: Organization) {
  const s = await loadEmailSettings(org.id);
  const route = await emailRouteFor(org.id);
  const cap = route.provider?.capacity ? await route.provider.capacity() : null;
  const platform = platformResendAccount();
  return {
    mode: s?.mode ?? 'PLATFORM',
    senderName: s?.senderName ?? null,
    replyTo: s?.replyTo ?? null,
    fromAddress: s?.fromAddress ?? null,
    dailyLimit: s?.dailyLimit ?? null,
    apiKeyHint: s?.apiKeyHint ?? null,
    hasApiKey: Boolean(s?.apiKeyCiphertext),
    hasWebhookSecret: Boolean(s?.webhookSecretCiphertext),
    webhookUrl: webhookUrl(org.id),
    lastTest: s?.lastTestAt ? { at: s.lastTestAt, ok: s.lastTestOk, error: s.lastTestError } : null,
    effective: {
      available: Boolean(route.provider),
      sender: route.provider?.sender ?? null,
      problem: route.problem,
      remainingToday: cap?.remainingToday ?? null,
      pausedUntil: cap?.blockedUntil ?? null,
    },
    platform: {
      available: Boolean(platform),
      address: platform ? addressOf(platform.from) : null,
      dailyLimit: platform?.dailyLimit ?? null,
      defaultSenderName: org.name,
      defaultReplyTo: org.contactEmail,
    },
  };
}

export async function updateEmailSettings(org: Organization, input: EmailSettingsInput, actor: Actor, req?: Req) {
  const current = await loadEmailSettings(org.id);
  const mode = input.mode ?? current?.mode ?? 'PLATFORM';
  const data: Prisma.OrganizationEmailSettingsUncheckedCreateInput = {
    organizationId: org.id,
    mode,
    senderName: input.senderName !== undefined ? input.senderName : (current?.senderName ?? null),
    replyTo: input.replyTo !== undefined ? input.replyTo : (current?.replyTo ?? null),
    fromAddress: input.fromAddress !== undefined ? input.fromAddress : (current?.fromAddress ?? null),
    dailyLimit: input.dailyLimit !== undefined ? input.dailyLimit : (current?.dailyLimit ?? null),
    apiKeyCiphertext: current?.apiKeyCiphertext ?? null,
    apiKeyHint: current?.apiKeyHint ?? null,
    webhookSecretCiphertext: current?.webhookSecretCiphertext ?? null,
    updatedById: actor.id,
  };
  if (input.apiKey) {
    data.apiKeyCiphertext = sealSecret(input.apiKey, org.id);
    data.apiKeyHint = secretHint(input.apiKey);
  }
  if (input.webhookSecret !== undefined) data.webhookSecretCiphertext = input.webhookSecret ? sealSecret(input.webhookSecret, org.id) : null;

  if (mode === 'PLATFORM') {
    // The organisation no longer uses its own account: do not keep its credentials.
    data.apiKeyCiphertext = null;
    data.apiKeyHint = null;
    data.webhookSecretCiphertext = null;
    data.fromAddress = null;
    data.dailyLimit = null;
  } else {
    if (!data.fromAddress) throw new AppError('Enter the address to send from (it must be on a domain verified in your Resend account).', 400);
    if (!data.apiKeyCiphertext || !openSecret(data.apiKeyCiphertext, org.id)) throw new AppError('Enter your Resend API key.', 400);
  }

  await prisma.organizationEmailSettings.upsert({ where: { organizationId: org.id }, create: data, update: data });
  invalidateEmailRoute(org.id);
  await writeAuditLog({
    action: 'ORGANIZATION_EMAIL_SETTINGS_UPDATED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ORGANIZATION',
    targetId: org.id,
    organizationId: org.id,
    // Never the key or the secret: only whether they changed.
    metadata: { mode, senderName: data.senderName ?? null, replyTo: data.replyTo ?? null, fromAddress: data.fromAddress ?? null, dailyLimit: data.dailyLimit ?? null, apiKeyChanged: Boolean(input.apiKey), webhookSecretChanged: input.webhookSecret !== undefined },
    req,
  });
  return getEmailSettings(org);
}

/** Sends a short test email to the person asking, through exactly the route voting links will use. */
export async function sendTestEmail(org: Organization, actor: Actor, req?: Req) {
  const settings = await loadEmailSettings(org.id);
  if (settings?.lastTestAt && Date.now() - settings.lastTestAt.getTime() < TEST_COOLDOWN_MS) throw new AppError('Please wait half a minute before sending another test.', 429);
  const route = await emailRouteFor(org.id);
  if (!route.provider?.sendEmail) throw new AppError(route.problem ?? 'Email is not available for this organisation.', 409);
  const me = await prisma.user.findUniqueOrThrow({ where: { id: actor.id }, select: { email: true } });

  let ok = true;
  let error: string | null = null;
  try {
    await route.provider.sendEmail(me.email, {
      subject: `Test email from ${org.name}`,
      text: `This is a test from ${org.name}'s election workspace. If you received it, voting links will be sent the same way.\n\nSent as: ${route.provider.sender ?? 'the platform address'}`,
      html: `<p>This is a test from <strong>${org.name.replace(/[&<>"']/g, '')}</strong>'s election workspace. If you received it, voting links will be sent the same way.</p>`,
    });
  } catch (err) {
    ok = false;
    const key = openSecret(settings?.apiKeyCiphertext, org.id);
    error = scrub(err instanceof Error ? err.message : 'The email could not be sent.', ...(key ? [key] : [])).slice(0, 300);
  }
  await prisma.organizationEmailSettings.upsert({
    where: { organizationId: org.id },
    create: { organizationId: org.id, lastTestAt: new Date(), lastTestOk: ok, lastTestError: error },
    update: { lastTestAt: new Date(), lastTestOk: ok, lastTestError: error },
  });
  await writeAuditLog({
    action: ok ? 'ORGANIZATION_EMAIL_TEST_SENT' : 'ORGANIZATION_EMAIL_TEST_FAILED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ORGANIZATION',
    targetId: org.id,
    organizationId: org.id,
    metadata: { mode: route.mode, ok },
    req,
  });
  return { ok, error, sentTo: me.email };
}
