import type { Request, Response } from 'express';
import * as authService from './auth.service';
import { writeAuditLog } from '../../lib/audit';
import { AppError } from '../../middleware/errorHandler';
import { getUserProfile } from '../organizations/org.service';
import { emailAvailable, passwordResetEmail, sendAccountEmail } from '../../lib/accountEmail';
import type { ForgotPasswordInput, LoginInput, ResetPasswordInput } from './auth.validation';

const REFRESH_COOKIE_NAME = 'ida_refresh_token';
const isProduction = process.env.NODE_ENV === 'production';

// Defaults to 'strict', correct when frontend/backend share a site (same host, or same registrable
// domain via subdomains — e.g. app.example.org + api.example.org). Set COOKIE_SAME_SITE=none in
// Render's env vars when deploying to default *.vercel.app/*.onrender.com domains, since those are
// cross-site and a Strict cookie would simply never be sent — see requireTrustedOrigin (compensates
// for the CSRF protection Strict was otherwise providing) in middleware/csrfOrigin.ts.
const COOKIE_SAME_SITE = (process.env.COOKIE_SAME_SITE ?? 'strict') as 'strict' | 'lax' | 'none';
// SameSite=None is only accepted by browsers on a Secure cookie, regardless of NODE_ENV.
const secureCookie = isProduction || COOKIE_SAME_SITE === 'none';

function setRefreshCookie(res: Response, token: string, expiresAt: Date) {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: secureCookie,
    sameSite: COOKIE_SAME_SITE,
    path: '/api/auth',
    expires: expiresAt,
  });
}

function clearRefreshCookie(res: Response) {
  // Clearing must echo the same attributes the cookie was set with, or some browsers won't
  // recognize it as the same cookie and won't actually overwrite/delete it.
  res.clearCookie(REFRESH_COOKIE_NAME, { path: '/api/auth', secure: secureCookie, sameSite: COOKIE_SAME_SITE });
}

export async function login(req: Request, res: Response) {
  const { email, password } = req.body as LoginInput;

  try {
    const session = await authService.login(email, password);
    setRefreshCookie(res, session.refreshToken, session.refreshTokenExpiresAt);
    // Sign-in is a platform-level event: it belongs to no single organisation.
    await writeAuditLog({
      action: 'ADMIN_LOGIN',
      actorId: session.user.id,
      actorRole: session.user.platformRole ?? 'USER',
      actorName: session.user.fullName,
      req,
    });
    res.json({ accessToken: session.accessToken, user: session.user });
  } catch (err) {
    await writeAuditLog({ action: 'ADMIN_LOGIN_FAILED', actorName: email, metadata: { email }, req });
    throw err;
  }
}

export async function refresh(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE_NAME];
  if (!token) throw new AppError('No active session', 401);

  const session = await authService.refresh(token);
  setRefreshCookie(res, session.refreshToken, session.refreshTokenExpiresAt);
  res.json({ accessToken: session.accessToken, user: session.user });
}

export async function logout(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE_NAME];
  const identity = await authService.logout(token);
  clearRefreshCookie(res);
  if (identity) {
    await writeAuditLog({ action: 'ADMIN_LOGOUT', actorId: identity.userId, actorRole: 'USER', actorName: identity.fullName, req });
  }
  res.status(204).send();
}

/** The signed-in person's profile: platform role and every active organisation membership. */
export async function me(req: Request, res: Response) {
  res.json({ user: await getUserProfile(req.user!.sub) });
}

export async function forgotPassword(req: Request, res: Response) {
  const { email } = req.body as ForgotPasswordInput;
  const rawToken = await authService.requestPasswordReset(email);

  if (rawToken) {
    await writeAuditLog({ action: 'ADMIN_PASSWORD_RESET_REQUESTED', actorName: email, metadata: { email }, req });
    // The response is the same whether or not delivery works, and the send is not awaited, so neither
    // the answer nor its timing reveals whether the account exists. A failure is recorded (without the
    // link) for the platform team to see.
    if (emailAvailable()) {
      void sendAccountEmail(email.trim(), passwordResetEmail({ token: rawToken, minutes: 60 })).catch(() =>
        writeAuditLog({ action: 'PASSWORD_RESET_EMAIL_FAILED', actorName: email, metadata: { email } }).catch(() => undefined)
      );
    } else {
      await writeAuditLog({ action: 'PASSWORD_RESET_EMAIL_FAILED', actorName: email, metadata: { email, reason: 'EMAIL_NOT_CONFIGURED' }, req });
    }
  }

  const devToken = !isProduction && rawToken ? { devToken: rawToken } : {};
  res.json({ message: 'If an account exists for that email, a reset link has been sent.', ...devToken });
}

export async function resetPassword(req: Request, res: Response) {
  const { token, password } = req.body as ResetPasswordInput;
  await authService.resetPassword(token, password);
  await writeAuditLog({ action: 'ADMIN_PASSWORD_RESET_COMPLETED', req });
  res.status(204).send();
}
