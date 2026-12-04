import jwt from 'jsonwebtoken';

/**
 * Identity only. Roles and memberships are deliberately NOT in the token: they are re-read from the
 * database on every request, so a removed membership or a changed role applies on the next click.
 */
export interface AccessTokenPayload {
  sub: string;
  fullName: string;
}

const ACCESS_TOKEN_TTL = '15m';

function getSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not configured');
  return secret;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign({ sub: payload.sub, fullName: payload.fullName }, getSecret(), { expiresIn: ACCESS_TOKEN_TTL });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  return jwt.verify(token, getSecret()) as AccessTokenPayload;
}
