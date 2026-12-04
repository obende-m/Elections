import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../lib/apiClient';
import type { OrganizationStatus, PlatformRole } from '../auth/types';

export type OrganizationType =
  | 'COMMUNITY_ASSOCIATION'
  | 'PROFESSIONAL_ASSOCIATION'
  | 'ALUMNI_ASSOCIATION'
  | 'STUDENT_ASSOCIATION'
  | 'SCHOOL'
  | 'RELIGIOUS_ORGANIZATION'
  | 'UNION'
  | 'COOPERATIVE'
  | 'CLUB'
  | 'OTHER';

export const ORG_TYPE_LABEL: Record<OrganizationType, string> = {
  COMMUNITY_ASSOCIATION: 'Community / development association',
  PROFESSIONAL_ASSOCIATION: 'Professional association',
  ALUMNI_ASSOCIATION: 'Alumni association',
  STUDENT_ASSOCIATION: 'Student association',
  SCHOOL: 'School',
  RELIGIOUS_ORGANIZATION: 'Church / religious organization',
  UNION: 'Union',
  COOPERATIVE: 'Cooperative',
  CLUB: 'Club',
  OTHER: 'Other',
};

export const ORG_STATUS_LABEL: Record<OrganizationStatus, string> = {
  PENDING_APPROVAL: 'Pending approval',
  ACTIVE: 'Active',
  SUSPENDED: 'Suspended',
  REJECTED: 'Rejected',
  ARCHIVED: 'Archived',
};

export const PLATFORM_ROLE_LABEL: Record<PlatformRole, string> = {
  PLATFORM_SUPER_ADMIN: 'Platform super admin',
  PLATFORM_ADMIN: 'Platform admin',
  PLATFORM_SUPPORT: 'Platform support',
};

export interface PlatformOrganization {
  id: string;
  slug: string;
  name: string;
  type: OrganizationType;
  status: OrganizationStatus;
  contactEmail: string | null;
  createdAt: string;
  approvedAt: string | null;
  suspendedAt: string | null;
  suspensionReason: string | null;
  electionCount: number;
  memberCount: number;
}

export interface Overview {
  organizations: Partial<Record<OrganizationStatus, number>>;
  elections: Partial<Record<string, number>>;
  activeMemberships: number;
  activeUsers: number;
  platformStaff: number;
  pendingApprovals: { id: string; name: string; slug: string; type: OrganizationType; contactEmail: string | null; createdAt: string }[];
}

export interface OrganizationDetail {
  organization: PlatformOrganization & { description: string | null; contactPhone: string | null; website: string | null; registrationNumber: string | null; timezone: string; defaultCountryCode: string | null };
  counts: { elections: number; members: number; electionsByStatus: Record<string, number> };
  owners: { fullName: string; email: string; status: string }[];
  /** Billing placeholder: no charging exists yet. */
  plan: { code: string; name: string; status: string; isDefault: boolean } | null;
  emailMode: 'PLATFORM' | 'OWN_RESEND';
  history: { id: string; action: string; actorName: string | null; timestamp: string; metadata: { reason?: string | null } | null }[];
}

export interface Health {
  database: 'ok' | 'error';
  databaseLatencyMs: number;
  messaging: { sms: boolean; whatsapp: 'off' | 'sandbox' | 'template' };
  storage: { candidatePhotos: boolean };
  publicRegistration: boolean;
  uptimeSeconds: number;
  nodeVersion: string;
  environment: string;
}

export interface StaffMember {
  id: string;
  email: string;
  fullName: string;
  platformRole: PlatformRole | null;
  isActive: boolean;
  createdAt: string;
}

export interface PlatformAuditEntry {
  id: string;
  timestamp: string;
  action: string;
  actorName: string | null;
  actorRole: string | null;
  targetType: string | null;
  ipAddress: string | null;
  organizationName: string | null;
}

export interface DailyActivity {
  day: string;
  signIns: number;
  failedSignIns: number;
  newOrganizations: number;
  electionsOpened: number;
  ballotsCast: number;
  messagesSent: number;
  messagesFailed: number;
}

export interface Activity {
  days: number;
  series: DailyActivity[];
  last24Hours: { signIns: number; failedSignIns: number; ballotsCast: number; messages: number; messagesFailed: number };
  runningElectionsTotal: number;
  runningElections: { organizationId: string; organizationName: string; running: number }[];
}

export interface MessagingStatus {
  channels: { channel: 'SMS' | 'WHATSAPP' | 'EMAIL'; available: boolean; provider: string | null; mode: string | null }[];
  email: {
    configured: boolean;
    address: string | null;
    dailyLimit: number | null;
    reserve: number;
    sentToday: number | null;
    remainingToday: number | null;
    pausedUntil: string | null;
    organizationsOnOwnAccount: number;
  };
  last7Days: { channel: string; status: string; count: number }[];
  topFailures: { channel: string; errorCode: string | null; count: number }[];
}

export interface PlatformUser {
  id: string;
  email: string;
  fullName: string;
  isActive: boolean;
  platformRole: PlatformRole | null;
  createdAt: string;
  lastSignInAt: string | null;
  memberships: { organizationId: string; organizationName: string; organizationStatus: OrganizationStatus; role: string; status: string }[];
}

export interface PlatformSettings {
  registrationOpen: boolean;
  registrationForcedClosed: boolean;
  supportEmail: string | null;
  announcement: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface CreateOrganizationValues {
  name: string;
  slug: string;
  type: OrganizationType;
  contactEmail?: string;
  timezone: string;
  defaultCountryCode?: string;
  owner: { email: string; fullName?: string; password?: string };
}

export const platformApi = {
  overview: () => apiRequest<Overview>('/platform/overview'),
  health: () => apiRequest<Health>('/platform/health'),
  organizations: () => apiRequest<{ organizations: PlatformOrganization[] }>('/platform/organizations'),
  organization: (id: string) => apiRequest<OrganizationDetail>(`/platform/organizations/${id}`),
  create: (data: CreateOrganizationValues) => apiRequest<{ organization: PlatformOrganization }>('/platform/organizations', { method: 'POST', body: data }),
  setStatus: (id: string, status: OrganizationStatus, reason?: string) =>
    apiRequest<{ organization: PlatformOrganization }>(`/platform/organizations/${id}/status`, { method: 'POST', body: { status, ...(reason ? { reason } : {}) } }),
  staff: () => apiRequest<{ staff: StaffMember[] }>('/platform/staff'),
  setStaffRole: (email: string, role: PlatformRole | null) => apiRequest<{ user: StaffMember }>('/platform/staff', { method: 'POST', body: { email, role } }),
  activity: (days: number) => apiRequest<Activity>(`/platform/activity?days=${days}`),
  messaging: () => apiRequest<MessagingStatus>('/platform/messaging'),
  users: (q: { search: string; status: '' | 'active' | 'inactive'; page: number; pageSize: number }) => {
    const params = new URLSearchParams({ page: String(q.page), pageSize: String(q.pageSize) });
    if (q.search.trim()) params.set('search', q.search.trim());
    if (q.status) params.set('status', q.status);
    return apiRequest<{ users: PlatformUser[]; total: number; page: number; pageSize: number }>(`/platform/users?${params}`);
  },
  setUserActive: (id: string, isActive: boolean, reason?: string) =>
    apiRequest<{ user: { id: string; isActive: boolean } }>(`/platform/users/${id}/status`, { method: 'POST', body: { isActive, ...(reason ? { reason } : {}) } }),
  settings: () => apiRequest<{ settings: PlatformSettings }>('/platform/settings'),
  updateSettings: (body: Partial<Pick<PlatformSettings, 'registrationOpen' | 'supportEmail' | 'announcement'>>) =>
    apiRequest<{ settings: PlatformSettings }>('/platform/settings', { method: 'PUT', body }),
  audit: (page: number, pageSize: number) => apiRequest<{ entries: PlatformAuditEntry[]; total: number; page: number; pageSize: number }>(`/platform/audit?page=${page}&pageSize=${pageSize}`),
};

export const usePlatformOverview = () => useQuery({ queryKey: ['platform', 'overview'], queryFn: platformApi.overview });
export const usePlatformHealth = () => useQuery({ queryKey: ['platform', 'health'], queryFn: platformApi.health });
export const usePlatformOrganizations = () => useQuery({ queryKey: ['platform', 'organizations'], queryFn: platformApi.organizations });
export const usePlatformOrganization = (id: string | null) =>
  useQuery({ queryKey: ['platform', 'organization', id], queryFn: () => platformApi.organization(id!), enabled: Boolean(id) });
export const usePlatformStaff = () => useQuery({ queryKey: ['platform', 'staff'], queryFn: platformApi.staff });
export const usePlatformAudit = (page: number, pageSize: number) => useQuery({ queryKey: ['platform', 'audit', page, pageSize], queryFn: () => platformApi.audit(page, pageSize) });

export const usePlatformActivity = (days: number) => useQuery({ queryKey: ['platform', 'activity', days], queryFn: () => platformApi.activity(days) });
export const usePlatformMessaging = () => useQuery({ queryKey: ['platform', 'messaging'], queryFn: platformApi.messaging });
export const usePlatformUsers = (q: Parameters<typeof platformApi.users>[0]) =>
  useQuery({ queryKey: ['platform', 'users', q], queryFn: () => platformApi.users(q), placeholderData: (prev) => prev });
export const usePlatformSettings = () => useQuery({ queryKey: ['platform', 'settings'], queryFn: platformApi.settings });

export function useSetUserActive() {
  const invalidate = useInvalidatePlatform();
  return useMutation({ mutationFn: ({ id, isActive, reason }: { id: string; isActive: boolean; reason?: string }) => platformApi.setUserActive(id, isActive, reason), onSuccess: invalidate });
}

export function useUpdatePlatformSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: platformApi.updateSettings,
    onSuccess: (r) => {
      qc.setQueryData(['platform', 'settings'], r);
      void qc.invalidateQueries({ queryKey: ['public-platform'] });
    },
  });
}

function useInvalidatePlatform() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['platform'] });
}

export function useSetOrganizationStatus() {
  const invalidate = useInvalidatePlatform();
  return useMutation({ mutationFn: ({ id, status, reason }: { id: string; status: OrganizationStatus; reason?: string }) => platformApi.setStatus(id, status, reason), onSuccess: invalidate });
}

export function useCreateOrganization() {
  const invalidate = useInvalidatePlatform();
  return useMutation({ mutationFn: platformApi.create, onSuccess: invalidate });
}

export function useSetStaffRole() {
  const invalidate = useInvalidatePlatform();
  return useMutation({ mutationFn: ({ email, role }: { email: string; role: PlatformRole | null }) => platformApi.setStaffRole(email, role), onSuccess: invalidate });
}

/** Status changes the server allows from each status (mirrors platform.service.ts). */
export const STATUS_ACTIONS: Record<OrganizationStatus, { to: OrganizationStatus; label: string; icon: string; needsReason: boolean; danger?: boolean }[]> = {
  PENDING_APPROVAL: [
    { to: 'ACTIVE', label: 'Approve', icon: 'check_circle', needsReason: false },
    { to: 'REJECTED', label: 'Reject', icon: 'cancel', needsReason: true, danger: true },
  ],
  ACTIVE: [
    { to: 'SUSPENDED', label: 'Suspend', icon: 'block', needsReason: true, danger: true },
    { to: 'ARCHIVED', label: 'Archive', icon: 'inventory_2', needsReason: true, danger: true },
  ],
  SUSPENDED: [
    { to: 'ACTIVE', label: 'Reactivate', icon: 'check_circle', needsReason: false },
    { to: 'ARCHIVED', label: 'Archive', icon: 'inventory_2', needsReason: true, danger: true },
  ],
  REJECTED: [{ to: 'ARCHIVED', label: 'Archive', icon: 'inventory_2', needsReason: true, danger: true }],
  ARCHIVED: [],
};
