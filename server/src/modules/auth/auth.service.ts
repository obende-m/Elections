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
  return { refreshToken, expiresAt };
}

export async function login(email: string, password: string): Promise<SessionResult> {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.isActive) {
    // Still burn an argon2 verification so response time doesn't reveal whether the account exists.
    await verifyPassword(await dummyHash(), password).catch(() => false);
    throw new AppError('Invalid email or password', 401);
  }

  const validPassword = await verifyPassword(user.passwordHash, password);
  if (!validPassword) {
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

  // Rotate: invalidate the old session and issue a new one. deleteMany (not delete) so a
  // concurrent duplicate call — two tabs, or React StrictMode's double effect-invocation in dev —
  // racing on the same refresh token doesn't crash on "record already deleted"; it just also rotates.
  await prisma.session.deleteMany({ where: { id: session.id } });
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
  await prisma.session.delete({ where: { id: session.id } });
  return { userId: session.userId, fullName: session.user.fullName };
}

/** Always resolves without revealing whether the email exists. Returns the raw token only for the caller to deliver (e.g. email); never logged. */
export async function requestPasswordReset(email: string): Promise<string | null> {
  // Case-insensitive, like adding members, invitations and registration: accounts carried over from the
  // original system may use mixed case.
  const user = await prisma.user.findFirst({ where: { email: { equals: email.trim(), mode: 'insensitive' } } });
  if (!user || !user.isActive) return null;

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
