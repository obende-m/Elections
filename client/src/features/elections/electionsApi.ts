import { apiRequest } from '../../lib/apiClient';
import { electionPath } from '../../lib/workspace';
import type { Election, ElectionFormValues, ElectionSummary } from './types';

/** List/create take the organisation explicitly: the workspace uses them before an election is selected. */
export const electionsApi = {
  list: (orgId: string) => apiRequest<{ elections: ElectionSummary[] }>(`/orgs/${orgId}/elections`),
  create: (orgId: string, data: ElectionFormValues) => apiRequest<{ election: Election }>(`/orgs/${orgId}/elections`, { method: 'POST', body: data }),
  duplicate: (orgId: string, electionId: string, data: { title: string; year?: number; includeVoters: boolean }) =>
    apiRequest<{ election: Election }>(`/orgs/${orgId}/elections/${electionId}/duplicate`, { method: 'POST', body: data }),

  getCurrent: () => apiRequest<{ election: Election }>(electionPath('')),
  update: (data: Partial<ElectionFormValues>) => apiRequest<{ election: Election }>(electionPath(''), { method: 'PATCH', body: data }),
  open: () => apiRequest<{ election: Election }>(electionPath('/open'), { method: 'POST' }),
  pause: () => apiRequest<{ election: Election }>(electionPath('/pause'), { method: 'POST' }),
  resume: () => apiRequest<{ election: Election }>(electionPath('/resume'), { method: 'POST' }),
  close: () => apiRequest<{ election: Election }>(electionPath('/close'), { method: 'POST' }),
  archive: () => apiRequest<{ election: Election }>(electionPath('/archive'), { method: 'POST' }),
  lock: (reason: string) => apiRequest<{ election: Election }>(electionPath('/lock'), { method: 'POST', body: { reason } }),
  unlock: (reason: string) => apiRequest<{ election: Election }>(electionPath('/unlock'), { method: 'POST', body: { reason } }),
};
