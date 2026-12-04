import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';

type DbClient = Prisma.TransactionClient | typeof prisma;

/**
 * Fixed id of the organisation that owns data carried over from the original single-organisation
 * system. The tenancy migration (20261122000000_organization_tenancy) creates it with this id when
 * the database already holds elections; see docs/DECISIONS.md D-012.
 */
export const LEGACY_ORGANIZATION_ID = '00000000-0000-4000-8000-000000000001';

/** The organisation an election belongs to. Child rows must always copy it from their election (the composite FKs reject anything else). */
export async function organizationIdOfElection(electionId: string, db: DbClient = prisma): Promise<string> {
  const election = await db.election.findUniqueOrThrow({ where: { id: electionId }, select: { organizationId: true } });
  return election.organizationId;
}

/** Lowercase letters, digits and single hyphens; 3-48 characters; must start and end with a letter or digit. */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,46}[a-z0-9]$/;

/** Slugs that would collide with platform routes or impersonate the platform itself. */
export const RESERVED_SLUGS = new Set(['admin', 'api', 'platform', 'vote', 'login', 'o', 'org', 'orgs', 'www', 'app', 'support', 'help', 'legacy-organization']);
