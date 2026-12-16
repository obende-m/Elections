import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { writeAuditLog } from '../../lib/audit';
import { readElectionSettings } from '../../lib/electionSettings';
import { maskPhone, providerFor, ProviderError, scrub } from '../../lib/messaging';
import { dialableNumber } from '../../lib/phoneKey';
import { getValidToken } from '../voters/voter.service';

type Req = import('express').Request;

/**
 * Optional phone verification before the ballot (Phase 8, D-010).
 *
 *  - A 6-digit code is sent by SMS to the phone REGISTERED on the voter roll (never one the voter types).
 *  - The code is stored only as HMAC-SHA256 under a server-held key, so a database copy cannot be brute-forced
 *    offline. It expires after CODE_TTL_MS and allows MAX_ATTEMPTS wrong tries, after which a new code is needed.
 *  - Sending is limited per link (cooldown, daily budget) in the database, and per IP by the route limiter.
 *  - A correct code returns a signed grant for THIS link, valid GRANT_TTL_SECONDS. Ballot and cast require the
 *    voting link AND the grant. Verification never consumes the link and never decides who has voted.
 *  - Neither the code nor anything about the ballot is logged or audited.
 */

export const CODE_TTL_MS = 5 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_MS = 30 * 1000;
export const MAX_SENDS_PER_DAY = 5;
export const GRANT_TTL_SECONDS = 30 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;

function derive(master: string | undefined, label: string): Buffer {
  if (!master) throw new Error('Server secrets are not configured');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(master, 'utf8'), Buffer.alloc(0), Buffer.from(label), 32));
}

const codeKey = () => derive(process.env.TOKEN_ENCRYPTION_KEY, 'election-platform/otp-code/v1');
// A separate key from admin sessions: a ballot grant can never be presented as a sign-in token, or vice versa.
const grantKey = () => derive(process.env.JWT_SECRET, 'election-platform/ballot-grant/v1');

function hashCode(tokenId: string, code: string): string {
  return crypto.createHmac('sha256', codeKey()).update(`${tokenId}:${code}`).digest('hex');
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function otpRequired(settings: unknown): boolean {
  return readElectionSettings(settings).otpMode === 'SMS';
}

export function signBallotGrant(tokenId: string, electionId: string, ttlSeconds = GRANT_TTL_SECONDS): string {
  return jwt.sign({ typ: 'ballot-access', eid: electionId }, grantKey(), { subject: tokenId, expiresIn: ttlSeconds, audience: 'ballot-access' });
}

/**
 * Called by getBallot and castVote. Throws 403 OTP_REQUIRED unless the request carries a valid grant for
 * exactly this link and election. Elections without OTP pass straight through.
 */
export function assertBallotAccess(token: { id: string; electionId: string }, settings: unknown, req?: Req): void {
  if (!otpRequired(settings)) return;
  const grant = req?.get('X-Ballot-Access');
  if (!grant) throw new AppError('Please verify your phone number before opening the ballot.', 403, 'OTP_REQUIRED');
  try {
    const payload = jwt.verify(grant, grantKey(), { audience: 'ballot-access' }) as jwt.JwtPayload;
    if (payload.typ !== 'ballot-access' || payload.sub !== token.id || payload.eid !== token.electionId) throw new Error('mismatch');
  } catch {
    throw new AppError('Your phone verification has expired or does not match this link. Please verify again.', 403, 'OTP_REQUIRED');
  }
}

async function loadForOtp(rawToken: string, req?: Req) {
  const token = await getValidToken(rawToken, req);
  const election = await prisma.election.findUniqueOrThrow({ where: { id: token.electionId } });
  if (!otpRequired(election.settings)) throw new AppError('This election does not use phone verification.', 409, 'OTP_NOT_REQUIRED');
  if (election.status !== 'ACTIVE' || election.isLocked) throw new AppError('Voting is not currently open for this election.', 409);
  return { token, election };
}

const audit = (action: string, token: { id: string; voterId: string; electionId: string }, req?: Req, metadata?: Record<string, string | number>) =>
  writeAuditLog({ action, actorId: token.voterId, actorRole: 'VOTER', targetType: 'VOTING_TOKEN', targetId: token.id, electionId: token.electionId, metadata, req });

/** Sends (or re-sends) a code to the voter's registered phone. */
export async function requestOtp(rawToken: string, req?: Req) {
  const { token, election } = await loadForOtp(rawToken, req);
  const phone = dialableNumber(token.voter);
  if (!phone) throw new AppError('There is no usable phone number on the voter roll for you. Please contact your electoral committee.', 409, 'NO_PHONE');
  const provider = providerFor('SMS');
  if (!provider?.sendText) throw new AppError('Phone verification is temporarily unavailable. Please contact your electoral committee.', 503);

  const now = new Date();
  const existing = await prisma.otpChallenge.findUnique({ where: { tokenId: token.id } });
  const windowFresh = existing && now.getTime() - existing.windowStartedAt.getTime() < DAY_MS;
  const sendCount = windowFresh ? existing!.sendCount : 0;
  if (existing?.lastSentAt && now.getTime() - existing.lastSentAt.getTime() < RESEND_COOLDOWN_MS) {
    const wait = Math.ceil((RESEND_COOLDOWN_MS - (now.getTime() - existing.lastSentAt.getTime())) / 1000);
    throw new AppError(`Please wait ${wait} seconds before asking for another code.`, 429, 'OTP_COOLDOWN');
  }
  if (sendCount >= MAX_SENDS_PER_DAY) {
    await audit('OTP_SEND_LIMIT_REACHED', token, req);
    throw new AppError('Too many codes have been requested for this link today. Please contact your electoral committee.', 429, 'OTP_SEND_LIMIT');
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const data = {
    codeHash: hashCode(token.id, code),
    expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    attempts: 0,
    sendCount: sendCount + 1,
    lastSentAt: now,
    verifiedAt: null,
    ...(windowFresh ? {} : { windowStartedAt: now }),
  };
  await prisma.otpChallenge.upsert({
    where: { tokenId: token.id },
    create: { tokenId: token.id, electionId: token.electionId, organizationId: token.organizationId, ...data },
    update: data,
  });

  const orgName = token.organization.name;
  const text = `${code} is your ${orgName} voting verification code. It expires in 5 minutes. Never share it with anyone.`;
  try {
    await provider.sendText(phone, text);
  } catch (err) {
    // Void the code that could not be delivered; never store or surface the code itself.
    await prisma.otpChallenge.update({ where: { tokenId: token.id }, data: { codeHash: null, expiresAt: null } });
    await audit('OTP_SEND_FAILED', token, req, { errorCode: err instanceof ProviderError ? (err.code ?? 'unknown') : 'unknown' });
    console.error('[OTP] send failed:', scrub(err instanceof Error ? err.message : 'unknown', code));
    throw new AppError('We could not send a code to your phone right now. Please try again in a moment.', 502);
  }
  await audit('OTP_SENT', token, req);
  return { sentTo: maskPhone(phone), expiresInSeconds: CODE_TTL_MS / 1000, resendInSeconds: RESEND_COOLDOWN_MS / 1000, sendsLeftToday: MAX_SENDS_PER_DAY - data.sendCount };
}

/** Checks a code. A correct code returns the ballot grant; wrong codes count towards the limit. */
export async function verifyOtp(rawToken: string, code: string, req?: Req) {
  const { token } = await loadForOtp(rawToken, req);
  const challenge = await prisma.otpChallenge.findUnique({ where: { tokenId: token.id } });
  if (!challenge?.codeHash || !challenge.expiresAt) throw new AppError('Please request a verification code first.', 400, 'OTP_NOT_SENT');
  if (challenge.attempts >= MAX_ATTEMPTS) throw new AppError('Too many incorrect codes. Please request a new code.', 429, 'OTP_LOCKED');
  if (challenge.expiresAt < new Date()) throw new AppError('This code has expired. Please request a new one.', 400, 'OTP_EXPIRED');

  // Count the attempt before comparing (atomic), so parallel guesses cannot exceed the limit.
  const counted = await prisma.$queryRaw<{ attempts: number }[]>`
    UPDATE otp_challenges SET attempts = attempts + 1
    WHERE id = ${challenge.id} AND attempts < ${MAX_ATTEMPTS} AND "codeHash" = ${challenge.codeHash}
    RETURNING attempts`;
  if (counted.length === 0) throw new AppError('Too many incorrect codes. Please request a new code.', 429, 'OTP_LOCKED');
  const attemptsNow = counted[0].attempts;

  if (!/^\d{6}$/.test(code) || !sameHash(hashCode(token.id, code), challenge.codeHash)) {
    const left = MAX_ATTEMPTS - attemptsNow;
    await audit('OTP_VERIFY_FAILED', token, req, { attemptsLeft: Math.max(left, 0) });
    if (left <= 0) throw new AppError('Too many incorrect codes. Please request a new code.', 429, 'OTP_LOCKED');
    throw new AppError(`That code is not correct. ${left} attempt${left === 1 ? '' : 's'} left.`, 400, 'OTP_INVALID');
  }

  // A code works once.
  await prisma.otpChallenge.update({ where: { id: challenge.id }, data: { codeHash: null, expiresAt: null, verifiedAt: new Date() } });
  await audit('OTP_VERIFIED', token, req);
  return { grant: signBallotGrant(token.id, token.electionId), expiresInSeconds: GRANT_TTL_SECONDS };
}
