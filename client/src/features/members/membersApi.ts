import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../lib/apiClient';
import { orgPath } from '../../lib/workspace';
import type { OrgRole } from '../auth/types';

export interface Member {
  membershipId: string;
  userId: string;
  email: string;
  fullName: string;
  role: OrgRole;
  status: 'ACTIVE' | 'SUSPENDED';
  accountActive: boolean;
  createdAt: string;
}

export interface AddMemberValues {
  email: string;
  fullName?: string;
  role: OrgRole;
  password?: string;
}

export const membersApi = {
  list: () => apiRequest<{ members: Member[] }>(orgPath('/members')),
  add: (data: AddMemberValues) => apiRequest<{ member: Member }>(orgPath('/members'), { method: 'POST', body: data }),
  changeRole: (id: string, role: OrgRole) => apiRequest<{ member: Member }>(orgPath(`/members/${id}/role`), { method: 'PATCH', body: { role } }),
  suspend: (id: string) => apiRequest<{ member: Member }>(orgPath(`/members/${id}/suspend`), { method: 'POST' }),
  reactivate: (id: string) => apiRequest<{ member: Member }>(orgPath(`/members/${id}/reactivate`), { method: 'POST' }),
  remove: (id: string) => apiRequest<void>(orgPath(`/members/${id}`), { method: 'DELETE' }),
  resetPassword: (id: string, password: string) => apiRequest<void>(orgPath(`/members/${id}/reset-password`), { method: 'POST', body: { password } }),
};

const KEY = ['org-members'];

export function useMembers() {
  return useQuery({ queryKey: KEY, queryFn: membersApi.list });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: KEY });
}

export function useAddMember() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: membersApi.add, onSuccess: invalidate });
}

export function useChangeMemberRole() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: ({ id, role }: { id: string; role: OrgRole }) => membersApi.changeRole(id, role), onSuccess: invalidate });
}

export function useSetMemberStatus() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: ({ id, active }: { id: string; active: boolean }) => (active ? membersApi.reactivate(id) : membersApi.suspend(id)), onSuccess: invalidate });
}

export function useRemoveMember() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => membersApi.remove(id), onSuccess: invalidate });
}

export function useResetMemberPassword() {
  return useMutation({ mutationFn: ({ id, password }: { id: string; password: string }) => membersApi.resetPassword(id, password) });
}

// ---- Email invitations ---------------------------------------------------------------------------

export interface Invitation {
  id: string;
  email: string;
  role: OrgRole;
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';
  expiresAt: string;
  invitedByName: string | null;
  sendCount: number;
  lastSentAt: string;
  acceptedAt: string | null;
  createdAt: string;
}

export const invitationsApi = {
  list: () => apiRequest<{ invitations: Invitation[]; emailAvailable: boolean }>(orgPath('/invitations')),
  create: (data: { email: string; role: OrgRole }) => apiRequest<{ invitation: Invitation }>(orgPath('/invitations'), { method: 'POST', body: data }),
  resend: (id: string) => apiRequest<{ invitation: Invitation }>(orgPath(`/invitations/${id}/resend`), { method: 'POST' }),
  revoke: (id: string) => apiRequest<{ invitation: Invitation }>(orgPath(`/invitations/${id}`), { method: 'DELETE' }),
};

const INVITES_KEY = ['org-invitations'];

/** Only for people who manage members (the server refuses everyone else). */
export function useInvitations(enabled: boolean) {
  return useQuery({ queryKey: INVITES_KEY, queryFn: invitationsApi.list, enabled });
}

function useInvalidateInvites() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: INVITES_KEY });
    void qc.invalidateQueries({ queryKey: KEY });
  };
}

export function useCreateInvitation() {
  const invalidate = useInvalidateInvites();
  return useMutation({ mutationFn: invitationsApi.create, onSuccess: invalidate });
}

export function useResendInvitation() {
  const invalidate = useInvalidateInvites();
  return useMutation({ mutationFn: invitationsApi.resend, onSuccess: invalidate });
}

export function useRevokeInvitation() {
  const invalidate = useInvalidateInvites();
  return useMutation({ mutationFn: invitationsApi.revoke, onSuccess: invalidate });
}
