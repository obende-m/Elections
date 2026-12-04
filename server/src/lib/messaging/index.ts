import { getSmsConfig, sendSmsInvite, sendSmsText, toPlainSmsText } from '../sms';
import { formatCloses, getWhatsappConfig, sendWhatsappInvite, TwilioSendError, whatsappMode, type InviteDetails } from '../whatsapp';
import { envValue } from '../whatsapp';
import { capacity, ResendError, sendResendEmail, type Capacity, type ResendAccount } from './resend';

export type { Capacity, ResendAccount } from './resend';

/**
 * Provider-independent messaging (docs/DECISIONS.md D-009). The distribution worker only ever talks to a
 * MessagingProvider for a channel; which provider that is comes from server configuration. Credentials
 * live in environment variables only, never in code, the database or any API response.
 *
 * Invariant for every adapter: the message (which carries the voting link) is handed to the provider and
 * nowhere else: not logged, not stored, not echoed in errors.
 */

export type Channel = 'SMS' | 'WHATSAPP' | 'EMAIL';
export const CHANNELS: Channel[] = ['SMS', 'WHATSAPP', 'EMAIL'];

export type MessageKind = 'INVITE' | 'REMINDER';
export type OutboundDetails = InviteDetails & {
  kind: MessageKind;
  /** Unique per minted link: a retried request can never deliver the same email twice. */
  idempotencyKey?: string;
};

export interface ProviderResult {
  providerMessageId: string | null;
  status: string;
}

export class ProviderError extends Error {
  constructor(message: string, public readonly code: string | null) {
    super(message);
  }
}

export interface MessagingProvider {
  /** Adapter name recorded on each MessageLog row. */
  readonly name: string;
  readonly channel: Channel;
  /** e.g. WhatsApp "sandbox" vs "template"; shown to admins as configuration status only. */
  readonly mode?: string;
  send(to: string, details: OutboundDetails): Promise<ProviderResult>;
  /** Plain text (verification codes). SMS providers only. The text must never be logged. */
  sendText?(to: string, text: string): Promise<ProviderResult>;
  /** Account email (invitations, password resets, approvals). EMAIL providers only. Content is never logged. */
  sendEmail?(to: string, message: EmailMessage): Promise<ProviderResult>;
  /** Whether sending may go ahead now (daily limits, a paused account). Absent means always. */
  capacity?(): Promise<Capacity>;
  /** The sender shown to recipients, when the provider knows it (email). */
  sender?: string;
}

export interface EmailMessage {
  subject: string;
  text: string;
  html: string;
}

// ---- Twilio (SMS, WhatsApp): the original system's code, behind the interface ------------------------

function twilioProvider(channel: 'SMS' | 'WHATSAPP'): MessagingProvider | null {
  if (channel === 'SMS') {
    const config = getSmsConfig();
    if (!config) return null;
    return {
      name: 'twilio',
      channel,
      send: wrapTwilio((to, d) => sendSmsInvite(config, to, d)),
      sendText: async (to, text) => {
        try {
          const r = await sendSmsText(config, to, text);
          return { providerMessageId: r.sid, status: r.status };
        } catch (err) {
          if (err instanceof TwilioSendError) throw new ProviderError(err.message, err.code);
          throw err;
        }
      },
    };
  }
  const config = getWhatsappConfig();
  if (!config) return null;
  return { name: 'twilio', channel, mode: whatsappMode(config), send: wrapTwilio((to, d) => sendWhatsappInvite(config, to, d)) };
}

function wrapTwilio(fn: (to: string, d: OutboundDetails) => Promise<{ sid: string; status: string }>) {
  return async (to: string, d: OutboundDetails): Promise<ProviderResult> => {
    try {
      const r = await fn(to, d);
      return { providerMessageId: r.sid, status: r.status };
    } catch (err) {
      if (err instanceof TwilioSendError) throw new ProviderError(err.message, err.code);
      throw err;
    }
  };
}

// ---- Resend (email) over its HTTPS API: no extra dependency ---------------------------------------

export function emailSubject(d: OutboundDetails): string {
  return d.kind === 'REMINDER' ? `Reminder: your voting link for ${d.electionTitle}` : `Your voting link for ${d.electionTitle}`;
}

export function emailText(d: OutboundDetails): string {
  const firstName = d.fullName.trim().split(/\s+/)[0] || 'Member';
  const closes = formatCloses(d.endTime, d.timeZone);
  return [
    `Dear ${firstName},`,
    '',
    d.kind === 'REMINDER'
      ? `This is a reminder that you have not yet voted in the ${d.electionTitle}. Here is your personal voting link (it replaces any earlier link):`
      : `You are invited to vote in the ${d.electionTitle}. Here is your personal voting link:`,
    '',
    d.votingLink,
    '',
    'This link is only for you and works for one vote. Please do not share or forward this email.',
    ...(closes ? ['', `Voting closes: ${closes}.`] : []),
    '',
    `${d.organizationName} Electoral Committee`,
  ].join('\n');
}

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function emailHtml(d: OutboundDetails): string {
  const paragraphs = emailText(d)
    .split('\n\n')
    .map((p) => (p.trim() === d.votingLink ? `<p><a href="${escapeHtml(d.votingLink)}" style="display:inline-block;padding:12px 20px;background:#0f5c5c;color:#fff;border-radius:8px;text-decoration:none">Open my voting link</a></p>` : `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`))
    .join('');
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2326">${paragraphs}</div>`;
}

/** The platform's own Resend account, from the environment (EMAIL_PROVIDER=resend). */
export function platformResendAccount(display?: { senderName?: string | null; replyTo?: string | null }): ResendAccount | null {
  if (envValue(process.env.EMAIL_PROVIDER) !== 'resend') return null;
  const apiKey = envValue(process.env.RESEND_API_KEY);
  const from = envValue(process.env.EMAIL_FROM);
  if (!apiKey || !from) return null;
  const limit = Number(envValue(process.env.RESEND_DAILY_LIMIT));
  const dailyLimit = Number.isInteger(limit) && limit > 0 ? limit : null;
  const reserveRaw = Number(envValue(process.env.RESEND_ACCOUNT_EMAIL_RESERVE));
  const reserve = dailyLimit === null ? 0 : Number.isInteger(reserveRaw) && reserveRaw >= 0 ? Math.min(reserveRaw, dailyLimit - 1) : Math.min(10, Math.floor(dailyLimit / 10));
  return {
    id: 'platform',
    apiKey,
    from: display?.senderName ? formatSender(display.senderName, addressOf(from)) : from,
    replyTo: display?.replyTo ?? null,
    dailyLimit,
    reserve,
    providerName: 'resend',
    organizationId: null,
  };
}

/** "Name <a@b>" or "a@b" → "a@b". */
export function addressOf(from: string): string {
  return from.match(/<([^>]+)>/)?.[1]?.trim() ?? from.trim();
}

/** A display name safe to put in a From header: no quotes, brackets, commas or control characters. */
export function formatSender(name: string, address: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\u0000-\u001f"<>,;:@\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64);
  return clean ? `${clean} <${address}>` : address;
}

export function resendProvider(account: ResendAccount): MessagingProvider {
  const post = async (to: string, m: EmailMessage, idempotencyKey?: string): Promise<ProviderResult> => {
    try {
      const r = await sendResendEmail(account, { to, ...m, idempotencyKey });
      return { providerMessageId: r.id, status: 'sent' };
    } catch (err) {
      if (err instanceof ResendError) throw new ProviderError(err.message, err.code);
      throw err;
    }
  };
  return {
    name: account.providerName,
    channel: 'EMAIL',
    sender: account.from,
    send: (to, d) => post(to, { subject: emailSubject(d), text: emailText(d), html: emailHtml(d) }, d.idempotencyKey),
    sendEmail: (to, m) => post(to, m),
    capacity: () => capacity(account),
  };
}

function resendPlatformProvider(): MessagingProvider | null {
  const account = platformResendAccount();
  return account ? resendProvider(account) : null;
}

// ---- Development: logs that a message would go out, with the destination masked, never the link --------

function logProvider(channel: Channel): MessagingProvider {
  return {
    name: 'log',
    channel,
    async send(to, d) {
      console.log(`[messaging:dev] ${d.kind} ${channel} to ${maskDestination(channel, to)} for "${toPlainSmsText(d.electionTitle)}" (content not logged)`);
      return { providerMessageId: null, status: 'sent' };
    },
    ...(channel === 'EMAIL'
      ? {
          async sendEmail(to: string) {
            console.log(`[messaging:dev] ACCOUNT EMAIL to ${maskDestination(channel, to)} (content not logged)`);
            return { providerMessageId: null, status: 'sent' };
          },
        }
      : {}),
    ...(channel === 'SMS'
      ? {
          async sendText(to: string) {
            console.log(`[messaging:dev] TEXT SMS to ${maskDestination(channel, to)} (content not logged)`);
            return { providerMessageId: null, status: 'sent' };
          },
        }
      : {}),
  };
}

// ---- Registry -------------------------------------------------------------------------------------

const overrides = new Map<Channel, MessagingProvider | null>();

/** Tests replace a channel's provider (e.g. with a capture adapter); pass null to restore configuration. */
export function setProviderForTests(channel: Channel, provider: MessagingProvider | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('setProviderForTests is only available in tests');
  if (provider) overrides.set(channel, provider);
  else overrides.delete(channel);
}

/**
 * The configured provider for a channel, or null when the channel is unavailable. The dev log adapter is
 * used only when MESSAGING_DEV_LOG=true outside production, so a misconfigured production server never
 * silently "sends" nothing.
 */
/** True while a test has replaced this channel's provider. */
export function hasTestOverride(channel: Channel): boolean {
  return overrides.has(channel);
}

export function providerFor(channel: Channel): MessagingProvider | null {
  if (overrides.has(channel)) return overrides.get(channel) ?? null;
  const real = channel === 'EMAIL' ? resendPlatformProvider() : twilioProvider(channel);
  if (real) return real;
  if (process.env.NODE_ENV !== 'production' && process.env.MESSAGING_DEV_LOG === 'true') return logProvider(channel);
  return null;
}

export function channelStatus(): { channel: Channel; available: boolean; provider: string | null; mode: string | null }[] {
  return CHANNELS.map((channel) => {
    const p = providerFor(channel);
    return { channel, available: Boolean(p), provider: p?.name ?? null, mode: p?.mode ?? null };
  });
}

// ---- Masking: what admins may see of a destination -------------------------------------------------

export function maskPhone(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/[^\d+]/g, '');
  if (digits.length < 7) return '•••';
  return `${digits.slice(0, digits.startsWith('+') ? 4 : 3)}•••••${digits.slice(-3)}`;
}

export function maskEmail(value: string | null | undefined): string | null {
  if (!value) return null;
  const [user, domain] = value.split('@');
  if (!domain) return '•••';
  return `${user.slice(0, 1)}•••@${domain}`;
}

export function maskDestination(channel: string, value: string | null | undefined): string | null {
  return channel === 'EMAIL' ? maskEmail(value) : maskPhone(value);
}

/** Removes any trace of a secret from text that might be stored or shown (provider error messages). */
export function scrub(text: string, ...secrets: string[]): string {
  let out = text;
  // Longest first: a link contains its token, and must disappear whole, not leave ".../vote/[redacted]".
  for (const s of [...secrets].filter(Boolean).sort((a, b) => b.length - a.length)) out = out.split(s).join('[redacted]');
  return out.slice(0, 500);
}
