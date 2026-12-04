import { apiRequest } from '../../lib/apiClient';
import { electionPath } from '../../lib/workspace';
import type { Position, PositionFormValues } from './types';

export const positionsApi = {
  list: () => apiRequest<{ positions: Position[] }>(electionPath('/positions')),
  create: (data: PositionFormValues) => apiRequest<{ position: Position }>(electionPath('/positions'), { method: 'POST', body: data }),
  update: (id: string, data: Partial<PositionFormValues>) =>
    apiRequest<{ position: Position }>(electionPath(`/positions/${id}`), { method: 'PATCH', body: data }),
  remove: (id: string) => apiRequest<void>(electionPath(`/positions/${id}`), { method: 'DELETE' }),
};
