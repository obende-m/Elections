import type { NextFunction, Request, Response } from 'express';
import { AppError } from './errorHandler';
import { verifyAccessToken, type AccessTokenPayload } from '../lib/jwt';
import { prisma } from '../lib/prisma';
import { hasPlatformPermission, type PlatformPermission } from '../lib/permissions';

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return next(new AppError('Authentication required', 401));
  }

  let payload: AccessTokenPayload;
  try {
    payload = verifyAccessToken(header.slice('Bearer '.length));
  } catch {
    return next(new AppError('Invalid or expired session', 401));
  }

  try {
    // The JWT is only a 15-minute bearer of identity; the account's *current* state is authoritative,
    // so a deactivated account or a changed platform role takes effect on the very next request.
    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: { isActive: true, fullName: true, platformRole: true },
    });
    if (!user || !user.isActive) {
      return next(new AppError('Invalid or expired session', 401));
    }
    req.user = { sub: payload.sub, fullName: user.fullName, platformRole: user.platformRole };
    next();
  } catch (err) {
    next(err);
  }
}

/** Platform administration routes. Organisation routes never consult this (see org.middleware.ts). */
export function requirePlatformPermission(permission: PlatformPermission) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new AppError('Authentication required', 401));
    if (!hasPlatformPermission(req.user.platformRole, permission)) return next(new AppError('Insufficient permissions', 403));
    next();
  };
}
