import { apiRequest } from '../../lib/apiClient';
import { electionPath } from '../../lib/workspace';
import type { ElectionAnalytics } from './types';

export const analyticsApi = {
  get: () => apiRequest<ElectionAnalytics>(electionPath('/results')),
};
