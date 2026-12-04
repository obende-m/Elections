import { apiRequest, apiUpload, apiDownload } from '../../lib/apiClient';
import { electionPath } from '../../lib/workspace';
import type { ImportReport, Voter, VoterFormValues, VoterListQuery, VoterListResult } from './types';

function buildQueryString(query: VoterListQuery): string {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.status) params.set('status', query.status);
  if (query.votingStatus) params.set('votingStatus', query.votingStatus);
  if (query.sent) params.set('sent', query.sent);
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export const votersApi = {
  list: (query: VoterListQuery) => apiRequest<VoterListResult>(electionPath(`/voters${buildQueryString(query)}`)),
  get: (id: string) => apiRequest<{ voter: Voter }>(electionPath(`/voters/${id}`)),
  create: (data: VoterFormValues) => apiRequest<{ voter: Voter }>(electionPath('/voters'), { method: 'POST', body: data }),
  update: (id: string, data: Partial<VoterFormValues>) =>
    apiRequest<{ voter: Voter }>(electionPath(`/voters/${id}`), { method: 'PATCH', body: data }),
  remove: (id: string) => apiRequest<void>(electionPath(`/voters/${id}`), { method: 'DELETE' }),
  activate: (id: string) => apiRequest<{ voter: Voter }>(electionPath(`/voters/${id}/activate`), { method: 'POST' }),
  deactivate: (id: string) => apiRequest<{ voter: Voter }>(electionPath(`/voters/${id}/deactivate`), { method: 'POST' }),
  revokeToken: (id: string) => apiRequest<void>(electionPath(`/voters/${id}/token/revoke`), { method: 'POST' }),
  import: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return apiUpload<{ report: ImportReport }>(electionPath('/voters/import'), formData);
  },
  exportVoters: (query: VoterListQuery) => apiDownload(electionPath(`/voters/export${buildQueryString(query)}`), 'voters.csv'),
};
