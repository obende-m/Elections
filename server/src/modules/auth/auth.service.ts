import { prisma } from '../../lib/prisma';
import { hashPassword, verifyPassword } from '../../lib/password';

let dummyHashPromise: Promise<string> | null = null;
function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword('not-a-real-password-for-timing-equalisation');
  return dummyHashPromise;
}
import { signAccessToken } from '../../lib/jwt';
import { generateOpaqueToken, hashToken } from '../../lib/tokens';
import { AppError } from '../../middleware/errorHandler';
import { getUserProfile, type UserProfile } from '../organizations/org.service';

const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * How long a refresh token stays usable after it has been exchanged (D-030). Long enough for a request
 * that was already on its way with the old token (a reload while a refresh was in flight, so the new
 * cookie was never stored; two tabs) to succeed; short enough that a leaked old token is of little use.
 */
export const REFRESH_ROTATION_GRACE_MS = 30 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

export interface SessionResult {
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  /** Identity, platform role and every active organisation membership with its resolved permissions. */
  user: UserProfile;
}

async function createSession(userId: string): Promise<{ refreshToken: string; expiresAt: Date }> {
  const refreshToken = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);
  await prisma.session.create({
    data: { userId, token: hashToken(refreshToken), expiresAt },
  });
  // Housekeeping: this person's expired sessions (including rotated ones past their grace) are inert; drop them.
  await prisma.session.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } });
  return { refreshToken, expiresAt };
}

/**
 * Accounts whose email equals `email` ignoring case, the exact spelling first. New accounts are always
 * stored in lowercase, but accounts carried over from the original system may differ only by case
 * (D-031), so a caller must decide what to do when there is more than one.
 */
async function accountsByEmail(email: string) {
  const wanted = email.trim();
  const rows = await prisma.user.findMany({ where: { email: { equals: wanted, mode: 'insensitive' } }, orderBy: { createdAt: 'asc' } });
  return rows.sort((a, b) => Number(b.email === wanted) - Number(a.email === wanted));
}

export async function login(email: string, password: string): Promise<SessionResult> {
  const candidates = (await accountsByEmail(email)).filter((u) => u.isActive);
  // Usually one account. With accounts differing only by case: the exact spelling, else the one account
  // whose password matches; anything still ambiguous is refused like a wrong password.
  let user: (typeof candidates)[number] | null = null;
  if (candidates.length === 1 || (candidates[0] && candidates[0].email === email.trim())) {
    user = (await verifyPassword(candidates[0]!.passwordHash, password)) ? candidates[0]! : null;
  } else if (candidates.length > 1) {
    const verified = [];
    for (const c of candidates) if (await verifyPassword(c.passwordHash, password).catch(() => false)) verified.push(c);
    user = verified.length === 1 ? verified[0]! : null;
  } else {
    // Still burn an argon2 verification so response time doesn't reveal whether the account exists.
    await verifyPassword(await dummyHash(), password).catch(() => false);
  }
  if (!user) {
    throw new AppError('Invalid email or password', 401);
  }

  const { refreshToken, expiresAt } = await createSession(user.id);
  const accessToken = signAccessToken({ sub: user.id, fullName: user.fullName });

  return {
    accessToken,
    refreshToken,
    refreshTokenExpiresAt: expiresAt,
    user: await getUserProfile(user.id),
  };
}

export async function refresh(rawRefreshToken: string): Promise<SessionResult> {
  const tokenHash = hashToken(rawRefreshToken);
  const session = await prisma.session.findUnique({ where: { token: tokenHash }, include: { user: true } });

  if (!session || session.expiresAt < new Date() || !session.user.isActive) {
    throw new AppError('Session expired. Please log in again.', 401);
  }

  // Rotate. The old session is not deleted at once: it is marked rotated and cut down to a short grace
  // window, so a request already carrying it (a reload while this refresh was in flight, whose new cookie
  // the browser never stored; two tabs) also gets a session instead of signing the person out. After the
  // window the old token is refused like any expired one. Only the first rotation shortens the expiry,
  // so repeating the old token cannot extend its window.
  const now = new Date();
  if (!session.rotatedAt) {
    const graceEnd = new Date(now.getTime() + REFRESH_ROTATION_GRACE_MS);
    await prisma.session.updateMany({
      where: { id: session.id, rotatedAt: null },
      data: { rotatedAt: now, expiresAt: graceEnd < session.expiresAt ? graceEnd : session.expiresAt },
    });
  }
  const { refreshToken, expiresAt } = await createSession(session.userId);
  const accessToken = signAccessToken({ sub: session.userId, fullName: session.user.fullName });

  return {
    accessToken,
    refreshToken,
    refreshTokenExpiresAt: expiresAt,
    user: await getUserProfile(session.userId),
  };
}

/** Deletes the session behind the refresh token, if any, and returns who it belonged to (for the audit log). */
export async function logout(rawRefreshToken: string | undefined): Promise<{ userId: string; fullName: string } | null> {
  if (!rawRefreshToken) return null;
  const session = await prisma.session.findUnique({ where: { token: hashToken(rawRefreshToken) }, include: { user: true } });
  if (!session) return null;
  // The session itself, plus this person's rotated sessions still inside their grace window (the tokens
  // this one replaced), so signing out leaves no usable token behind. Other devices are not affected.
  await prisma.session.deleteMany({ where: { OR: [{ id: session.id }, { userId: session.userId, rotatedAt: { not: null } }] } });
  return { userId: session.userId, fullName: session.user.fullName };
}

/** Always resolves without revealing whether the email exists. Returns the raw token only for the caller to deliver (e.g. email); never logged. */
export async function requestPasswordReset(email: string): Promise<string | null> {
  // Case-insensitive, like sign-in. With accounts differing only by case, only the exact spelling gets a
  // link (never an arbitrary one of them); the answer to the caller is the same either way.
  const matches = (await accountsByEmail(email)).filter((u) => u.isActive);
  const user = matches.length === 1 ? matches[0] : matches.find((u) => u.email === email.trim());
  if (!user) return null;

  const rawToken = generateOpaqueToken(32);
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordResetTokenHash: hashToken(rawToken),
      passwordResetExpiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MS),
    },
  });

  return rawToken;
}

export async function resetPassword(rawToken: string, newPassword: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { passwordResetTokenHash: hashToken(rawToken) } });

  if (!user || !user.passwordResetExpiresAt || user.passwordResetExpiresAt < new Date()) {
    throw new AppError('This reset link is invalid or has expired.', 400);
  }

  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(newPassword),
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
      },
    }),
    prisma.session.deleteMany({ where: { userId: user.id } }),
  ]);
}
