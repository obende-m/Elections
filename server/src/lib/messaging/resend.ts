import crypto from 'node:crypto';
import { prisma } from '../prisma';
import { runOutsideTenant } from '../tenantContext';

/**
 * Resend's HTTPS email API, with no SDK dependency. Behaviour follows Resend's documentation:
 * - every request carries a User-Agent (requests without one are refused with 403);
 * - an Idempotency-Key per voting-link email, so a retried request can never send it twice (keys are
 *   honoured for 24 hours);
 * - at most ~8 requests per second per account, under Resend's default 10/s per team; a 429
 *   rate_limit_exceeded is retried after a pause, reusing the same idempotency key;
 * - daily_quota_exceeded (resets at midnight UTC) and monthly_quota_exceeded pause the account until
 *   the reset, so a send never burns through a queue of voters it cannot email.
 *
 * Accounts with a known daily limit (Resend's free plan: 100 a day) also stop *before* reaching it:
 * the distribution worker asks capacity() before it creates a voter's link.
 */

export interface ResendAccount {
  /** 'platform', or 'org:<id>' for an organisation's own account: the unit for pacing and quotas. */
  id: string;
  apiKey: string;
  /** e.g. "Hillside School <elections@platform.example>" */
  from: string;
  replyTo: string | null;
  /** Emails per UTC day this account may send, if known. */
  dailyLimit: number | null;
  /** Emails per day kept free for account emails (password resets, invitations) on a shared account. */
  reserve: number;
  /** Provider name written on message logs ('resend' or 'resend-org'). */
  providerName: string;
  organizationId: string | null;
}

export interface ResendEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey?: string;
}

export class ResendError extends Error {
  constructor(message: string, public readonly code: string | null, public readonly status: number) {
    super(message);
  }
}

const USER_AGENT = 'election-platform/1.0';
const MIN_INTERVAL_MS = 125; // about 8 a second
const RATE_LIMIT_RETRIES = 2;

function baseUrl(): string {
  // Tests point this at a local fake; it is ignored outside tests.
  return process.env.NODE_ENV === 'test' && process.env.RESEND_API_URL ? process.env.RESEND_API_URL : 'https://api.resend.com';
}

const nextSlot = new Map<string, number>();
const pausedUntil = new Map<string, Date>();

async function pace(accountId: string) {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(accountId) ?? 0);
  nextSlot.set(accountId, at + MIN_INTERVAL_MS);
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

export function nextUtcMidnight(from = new Date()): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + 1));
}

function nextUtcMonth(from = new Date()): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
}

/**
 * Emails this account sent today (UTC) for voting links, as recorded on message logs.
 * The platform account is shared by every organisation, so its usage must be counted across all of
 * them. Inside an organisation's request, row-level security would show only that organisation's
 * sends and overstate what is left; the count therefore runs outside the tenant scope. It returns a
 * single number about the account and no row data.
 */
export async function sentToday(account: ResendAccount): Promise<number> {
  const start = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
  // `async` + `await`: a Prisma query runs when awaited, so it must be awaited inside the callback.
  return runOutsideTenant(async () => await prisma.messageLog.count({
    where: {
      provider: account.providerName,
      channel: 'EMAIL',
      createdAt: { gte: start },
      status: { not: 'failed' },
      ...(account.organizationId && account.providerName === 'resend-org' ? { organizationId: account.organizationId } : {}),
    },
  }));
}

export interface Capacity {
  /** Null when sending may go ahead now. */
  blockedUntil: Date | null;
  reason: string | null;
  /** Voting-link emails still available today, when the daily limit is known. */
  remainingToday: number | null;
}

export async function capacity(account: ResendAccount): Promise<Capacity> {
  const paused = pausedUntil.get(account.id);
  if (paused && paused > new Date()) {
    return { blockedUntil: paused, reason: 'The email account has reached its sending limit; sending resumes when it resets (Resend resets daily limits at 00:00 UTC).', remainingToday: 0 };
  }
  if (paused) pausedUntil.delete(account.id);
  if (account.dailyLimit === null) return { blockedUntil: null, reason: null, remainingToday: null };
  const remaining = Math.max(0, account.dailyLimit - account.reserve - (await sentToday(account)));
  if (remaining > 0) return { blockedUntil: null, reason: null, remainingToday: remaining };
  return {
    blockedUntil: nextUtcMidnight(),
    reason: `Today's email allowance (${account.dailyLimit} a day${account.reserve ? `, ${account.reserve} kept for sign-in emails` : ''}) is used up; sending resumes after 00:00 UTC.`,
    remainingToday: 0,
  };
}

/** For tests only. */
export function resetResendStateForTests() {
  nextSlot.clear();
  pausedUntil.clear();
}

export async function sendResendEmail(account: ResendAccount, email: ResendEmail): Promise<{ id: string | null }> {
  const body = JSON.stringify({
    from: account.from,
    to: [email.to],
    subject: email.subject,
    text: email.text,
    html: email.html,
    ...(account.replyTo ? { reply_to: account.replyTo } : {}),
  });
  for (let attempt = 0; ; attempt++) {
    await pace(account.id);
    let res: Response;
    try {
      res = await fetch(`${baseUrl()}/emails`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${account.apiKey}`,
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
          ...(email.idempotencyKey ? { 'Idempotency-Key': email.idempotencyKey } : {}),
        },
        body,
      });
    } catch {
      throw new ResendError('Could not reach the email provider.', null, 0);
    }
    const payload = (await res.json().catch(() => ({}))) as { id?: string; name?: string; message?: string };
    if (res.ok) return { id: payload.id ?? null };

    const code = typeof payload.name === 'string' ? payload.name : String(res.status);
    if (code === 'daily_quota_exceeded') pausedUntil.set(account.id, nextUtcMidnight());
    if (code === 'monthly_quota_exceeded') pausedUntil.set(account.id, nextUtcMonth());
    if (res.status === 429 && code !== 'daily_quota_exceeded' && code !== 'monthly_quota_exceeded' && attempt < RATE_LIMIT_RETRIES) {
      const wait = Math.min(10, Number(res.headers.get('retry-after')) || 1) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    throw new ResendError(typeof payload.message === 'string' ? payload.message : `Email provider returned HTTP ${res.status}`, code, res.status);
  }
}

// ---- Delivery webhooks (Svix signatures) -----------------------------------------------------------

/** Our choice: Svix's documentation leaves the replay window to the receiver. */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

/**
 * Verifies a Resend webhook as Svix documents it: HMAC-SHA256, keyed with the base64-decoded part of
 * the "whsec_" secret, over `${svix-id}.${svix-timestamp}.${raw body}`; the svix-signature header holds
 * space-separated "v1,<base64>" values, any of which may match.
 */
export function verifyResendWebhook(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, rawBody: Buffer, now = Date.now()): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !secret.startsWith('whsec_')) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  if (key.length === 0) return false;
  const expected = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest();
  return signature.split(' ').some((part) => {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}
