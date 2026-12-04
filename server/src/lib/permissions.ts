import type { OrgRole, PlatformRole } from '@prisma/client';

/**
 * Organisation permissions. Routes check permissions, never role names, so roles can later become
 * configurable per organisation without touching a single route (D-006). The UI receives the
 * resolved list for each membership and only uses it to decide what to show; the server re-checks.
 */
export const ORG_PERMISSIONS = [
  'org.view',
  'org.settings.manage',
  'org.members.manage',
  'committee.manage',
  'election.create',
  'election.edit',
  'election.lifecycle',
  'election.lock',
  'election.unlock',
  'election.archive',
  'tallies.reconcile',
  'ballot.manage',
  'voters.view',
  'voters.manage',
  'distribution.send',
  'distribution.view',
  'results.view',
  'reports.export',
  'audit.view',
  'votes.records.view',
  'receipts.verify',
] as const;

export type OrgPermission = (typeof ORG_PERMISSIONS)[number];

const READ_ONLY: OrgPermission[] = ['org.view', 'voters.view', 'distribution.view', 'results.view', 'reports.export', 'audit.view'];
const OPERATIONS: OrgPermission[] = [...READ_ONLY, 'ballot.manage', 'voters.manage', 'distribution.send'];
const COMMITTEE: OrgPermission[] = [
  ...OPERATIONS,
  'election.create',
  'election.edit',
  'election.lifecycle',
  'election.lock',
  'votes.records.view',
  'receipts.verify',
];

const MATRIX: Record<OrgRole, readonly OrgPermission[]> = {
  ORG_OWNER: ORG_PERMISSIONS,
  // Runs the organisation (people, settings, data entry) but does not run the vote itself: opening,
  // closing, locking and reading individual vote records stay with the electoral committee.
  ORG_ADMIN: [...OPERATIONS, 'org.settings.manage', 'org.members.manage', 'election.create', 'election.edit'],
  COMMITTEE_CHAIR: [...COMMITTEE, 'committee.manage', 'election.unlock', 'election.archive', 'tallies.reconcile'],
  // Identical powers to the original system's ELECTION_COMMITTEE role.
  COMMITTEE_MEMBER: COMMITTEE,
  // Identical powers to the original system's ADMIN role.
  ELECTION_OFFICER: OPERATIONS,
  AUDITOR: READ_ONLY,
};

export function permissionsFor(role: OrgRole): OrgPermission[] {
  return [...MATRIX[role]];
}

export function hasPermission(role: OrgRole, permission: OrgPermission): boolean {
  return MATRIX[role].includes(permission);
}

/** Roles a committee chair may hand out or take away (committee.manage); never the organisation's leadership roles. */
const COMMITTEE_ASSIGNABLE: readonly OrgRole[] = ['COMMITTEE_MEMBER', 'ELECTION_OFFICER', 'AUDITOR'];

/**
 * Whether `actor` may give a member role `target`, or change/remove a member who currently holds `target`.
 * Owners manage everyone; organisation admins everyone except owners; a committee chair only the
 * committee/operations/auditor roles. Everyone else manages nobody.
 */
export function canManageRole(actor: OrgRole, target: OrgRole): boolean {
  if (actor === 'ORG_OWNER') return true;
  if (actor === 'ORG_ADMIN') return target !== 'ORG_OWNER';
  if (actor === 'COMMITTEE_CHAIR') return COMMITTEE_ASSIGNABLE.includes(target);
  return false;
}

// ---------------------------------------------------------------------------
// Platform permissions — about running the platform, never about an organisation's election data.
// ---------------------------------------------------------------------------

export type PlatformPermission = 'platform.organizations.view' | 'platform.organizations.manage' | 'platform.users.manage' | 'platform.audit.view' | 'platform.settings.manage';

const PLATFORM_MATRIX: Record<PlatformRole, readonly PlatformPermission[]> = {
  PLATFORM_SUPER_ADMIN: ['platform.organizations.view', 'platform.organizations.manage', 'platform.users.manage', 'platform.audit.view', 'platform.settings.manage'],
  PLATFORM_ADMIN: ['platform.organizations.view', 'platform.organizations.manage', 'platform.audit.view'],
  PLATFORM_SUPPORT: ['platform.organizations.view'],
};

export function platformPermissionsFor(role: PlatformRole | null | undefined): PlatformPermission[] {
  return role ? [...PLATFORM_MATRIX[role]] : [];
}

export function hasPlatformPermission(role: PlatformRole | null | undefined, permission: PlatformPermission): boolean {
  return !!role && PLATFORM_MATRIX[role].includes(permission);
}
