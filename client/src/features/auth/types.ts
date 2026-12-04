/** Mirrors server/src/lib/permissions.ts. The server re-checks every request; the UI only uses these to decide what to show. */
export type OrgPermission =
  | 'org.view'
  | 'org.settings.manage'
  | 'org.members.manage'
  | 'committee.manage'
  | 'election.create'
  | 'election.edit'
  | 'election.lifecycle'
  | 'election.lock'
  | 'election.unlock'
  | 'election.archive'
  | 'tallies.reconcile'
  | 'ballot.manage'
  | 'voters.view'
  | 'voters.manage'
  | 'distribution.send'
  | 'distribution.view'
  | 'results.view'
  | 'reports.export'
  | 'audit.view'
  | 'votes.records.view'
  | 'receipts.verify';

export type OrgRole = 'ORG_OWNER' | 'ORG_ADMIN' | 'COMMITTEE_CHAIR' | 'COMMITTEE_MEMBER' | 'ELECTION_OFFICER' | 'AUDITOR';
export type PlatformRole = 'PLATFORM_SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT';
export type OrganizationStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'SUSPENDED' | 'REJECTED' | 'ARCHIVED';

export interface MembershipSummary {
  organizationId: string;
  slug: string;
  name: string;
  logoUrl: string | null;
  organizationStatus: OrganizationStatus;
  timezone: string;
  role: OrgRole;
  permissions: OrgPermission[];
}

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  platformRole: PlatformRole | null;
  platformPermissions: string[];
  organizations: MembershipSummary[];
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface LoginResponse {
  accessToken: string;
  user: AuthUser;
}

export const ORG_ROLE_LABEL: Record<OrgRole, string> = {
  ORG_OWNER: 'Owner',
  ORG_ADMIN: 'Organization admin',
  COMMITTEE_CHAIR: 'Committee chair',
  COMMITTEE_MEMBER: 'Committee member',
  ELECTION_OFFICER: 'Election officer',
  AUDITOR: 'Auditor / observer',
};

export const ORG_ROLE_DESCRIPTION: Record<OrgRole, string> = {
  ORG_OWNER: 'Everything, including members, unlock and archive',
  ORG_ADMIN: 'Members, settings, ballot and voter data; not the vote itself',
  COMMITTEE_CHAIR: 'Runs elections end to end; manages committee roles',
  COMMITTEE_MEMBER: 'Opens, closes and locks elections; vote records',
  ELECTION_OFFICER: 'Ballot and voter data entry; sends voting links',
  AUDITOR: 'Read-only: results, reports and the audit trail',
};
