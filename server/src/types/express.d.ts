import type { Election, Organization, OrganizationMembership, PlatformRole } from '@prisma/client';

/** The signed-in person, re-read from the database on every request (requireAuth). */
export interface AuthenticatedUser {
  sub: string;
  fullName: string;
  platformRole: PlatformRole | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      /** Set by resolveOrganization: the organisation in the URL, only after membership was verified. */
      organization?: Organization;
      /** The caller's ACTIVE membership in req.organization. */
      membership?: OrganizationMembership;
      /** Set by resolveElection: the election in the URL, loaded WHERE organizationId = req.organization.id. */
      election?: Election;
      /** Exact request bytes, kept only for /api/webhooks/* (signature verification). */
      rawBody?: Buffer;
    }
  }
}

export {};
