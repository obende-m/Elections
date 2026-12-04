import { apiRequest, apiUpload } from '../../lib/apiClient';
import { electionPath } from '../../lib/workspace';
import type { Candidate, CandidateFormValues } from './types';

export const candidatesApi = {
  list: (positionId?: string) =>
    apiRequest<{ candidates: Candidate[] }>(electionPath(`/candidates${positionId ? `?positionId=${positionId}` : ''}`)),
  create: (data: CandidateFormValues) => apiRequest<{ candidate: Candidate }>(electionPath('/candidates'), { method: 'POST', body: data }),
  update: (id: string, data: Partial<CandidateFormValues>) =>
    apiRequest<{ candidate: Candidate }>(electionPath(`/candidates/${id}`), { method: 'PATCH', body: data }),
  remove: (id: string) => apiRequest<void>(electionPath(`/candidates/${id}`), { method: 'DELETE' }),
  uploadPhoto: (id: string, file: File) => {
    const formData = new FormData();
    formData.append('photo', file);
    return apiUpload<{ candidate: Candidate }>(electionPath(`/candidates/${id}/photo`), formData);
  },
  removePhoto: (id: string) => apiRequest<{ candidate: Candidate }>(electionPath(`/candidates/${id}/photo`), { method: 'DELETE' }),
};
