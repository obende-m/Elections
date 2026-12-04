import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { applyScheduledTransition } from '../../lib/election';
import { hasPermission, type OrgPermission } from '../../lib/permissions';
import { runAsTenant } from '../../lib/tenantContext';

/**
 * Tenant isolation, layer L4 (docs/TENANT_SECURITY.md). Resolves `:orgId` to an organisation ONLY
 * through the caller's own active membership. A non-member, a suspended member, and a made-up id all
 * get the same 404, so the response never confirms that another organisation exists. A platform role
 * is never consulted here: platform staff have no organisation access unless they are members.
 *
 * Once verified, the rest of the request runs inside runAsTenant (layer L6): every query it makes is
 * limited by Postgres row-level security to this organisation.
 */
export async function resolveOrganization(req: Request, _res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError('Authentication required', 401);
    const orgId = req.params.orgId;
    const membership = await prisma.organizationMembership.findUnique({
      where: { userId_organizationId: { userId: req.user.sub, organizationId: orgId } },
      include: { organization: true },
    });
    if (!membership || membership.status !== 'ACTIVE') throw new AppError('Organization not found', 404);
    const { organization, ...rest } = membership;
    req.organization = organization;
    req.membership = rest;
    runAsTenant(organization.id, () => next());
  } catch (err) {
    next(err);
  }
}

/**
 * Everything except reading the organisation's own profile requires the organisation to be ACTIVE.
 * A pending, suspended, rejected or archived organisation is frozen for its members (voting is
 * refused separately, in voter.service.ts's getValidToken).
 */
export function requireActiveOrganization(req: Request, _res: Response, next: NextFunction) {
  if (req.organization?.status !== 'ACTIVE') {
    return next(new AppError('This organization is not active. Contact the platform administrators.', 403));
  }
  next();
}

export function requireOrgPermission(...permissions: OrgPermission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.membership) return next(new AppError('Organization not found', 404));
    if (!permissions.some((p) => hasPermission(req.membership!.role, p))) {
      return next(new AppError('Insufficient permissions', 403));
    }
    next();
  };
}

/**
 * Resolves `:electionId` strictly inside req.organization. An election belonging to any other
 * organisation is indistinguishable from one that does not exist (404). Also applies the election's
 * scheduled open/close, exactly as the original "current election" lookup did on every admin request.
 */
export async function resolveElection(req: Request, _res: Response, next: NextFunction) {
  try {
    if (!req.organization) throw new AppError('Organization not found', 404);
    const election = await prisma.election.findFirst({
      where: { id: req.params.electionId, organizationId: req.organization.id },
    });
    if (!election) throw new AppError('Election not found', 404);
    req.election = await applyScheduledTransition(election);
    next();
  } catch (err) {
    next(err);
  }
}
