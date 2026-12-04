import type { OrganizationEmailSettings } from '@prisma/client';
import { prisma } from '../prisma';
import { openSecret } from '../secretBox';
import { CHANNELS, formatSender, hasTestOverride, platformResendAccount, providerFor, resendProvider, type Channel, type MessagingProvider } from './index';

/**
 * Which provider sends an organisation's voting links on a channel. SMS and WhatsApp are platform-wide.
 * Email follows the organisation's email settings:
 * - PLATFORM (default): the platform's Resend account, shown as the organisation ("Hillside School
 *   <elections@platform>"), with replies going to the organisation's reply-to (or contact) address;
 * - OWN_RESEND: the organisation's own Resend account and verified address. If that is incomplete or
 *   its key cannot be read, email is unavailable for the organisation. It never silently falls back to
 *   the platform account, because the organisation chose otherwise.
 * Settings are cached briefly per process; saving them clears the cache.
 */
const TTL_MS = 30_000;
const cache = new Map<string, { at: number; value: EmailRoute }>();

export interface EmailRoute {
  provider: MessagingProvider | null;
  mode: 'PLATFORM' | 'OWN_RESEND';
  /** Why email is unavailable for this organisation, in words an administrator can act on. */
  problem: string | null;
}

export function invalidateEmailRoute(organizationId: string) {
  cache.delete(organizationId);
}

export async function loadEmailSettings(organizationId: string) {
  return prisma.organizationEmailSettings.findUnique({ where: { organizationId } });
}

export function buildEmailRoute(
  organizationId: string,
  org: { name: string; contactEmail: string | null },
  settings: OrganizationEmailSettings | null
): EmailRoute {
  if (settings?.mode === 'OWN_RESEND') {
    const apiKey = openSecret(settings.apiKeyCiphertext, organizationId);
    if (!settings.fromAddress) return { provider: null, mode: 'OWN_RESEND', problem: 'Add the sending address from your Resend account.' };
    if (!apiKey) return { provider: null, mode: 'OWN_RESEND', problem: 'Enter your Resend API key again (it is missing or can no longer be read).' };
    return {
      mode: 'OWN_RESEND',
      problem: null,
      provider: resendProvider({
        id: `org:${organizationId}`,
        apiKey,
        from: formatSender(settings.senderName || org.name, settings.fromAddress),
        replyTo: settings.replyTo ?? null,
        dailyLimit: settings.dailyLimit ?? null,
        reserve: 0,
        providerName: 'resend-org',
        organizationId,
      }),
    };
  }
  const account = platformResendAccount({ senderName: settings?.senderName || org.name, replyTo: settings?.replyTo || org.contactEmail });
  if (account) return { provider: resendProvider({ ...account, organizationId }), mode: 'PLATFORM', problem: null };
  // Development log adapter (never in production), or nothing.
  const fallback = providerFor('EMAIL');
  return { provider: fallback, mode: 'PLATFORM', problem: fallback ? null : 'Email is not set up on this platform yet. Connect your own Resend account, or ask the platform team.' };
}

export async function emailRouteFor(organizationId: string): Promise<EmailRoute> {
  if (hasTestOverride('EMAIL')) return { provider: providerFor('EMAIL'), mode: 'PLATFORM', problem: null };
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const [org, settings] = await Promise.all([
    prisma.organization.findUnique({ where: { id: organizationId }, select: { name: true, contactEmail: true } }),
    loadEmailSettings(organizationId),
  ]);
  const value = org ? buildEmailRoute(organizationId, org, settings) : { provider: null, mode: 'PLATFORM' as const, problem: 'Organisation not found.' };
  cache.set(organizationId, { at: Date.now(), value });
  return value;
}

/** The provider that sends this organisation's messages on a channel, or null if unavailable. */
export async function resolveProvider(channel: Channel, organizationId: string): Promise<MessagingProvider | null> {
  if (channel === 'EMAIL') return (await emailRouteFor(organizationId)).provider;
  return providerFor(channel);
}

export async function channelStatusFor(organizationId: string) {
  return Promise.all(
    CHANNELS.map(async (channel) => {
      const p = await resolveProvider(channel, organizationId);
      const route = channel === 'EMAIL' ? await emailRouteFor(organizationId) : null;
      const cap = p?.capacity ? await p.capacity() : null;
      return {
        channel,
        available: Boolean(p),
        provider: p?.name ?? null,
        mode: p?.mode ?? null,
        sender: p?.sender ?? null,
        problem: route?.problem ?? null,
        remainingToday: cap?.remainingToday ?? null,
        pausedUntil: cap?.blockedUntil ?? null,
      };
    })
  );
}
