import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../../lib/apiClient';

export interface PublicPlatformInfo {
  registrationOpen: boolean;
  supportEmail: string | null;
  announcement: string | null;
}

/** Public platform information (support contact, workspace announcement). Safe to show anyone. */
export const usePublicPlatformInfo = () =>
  useQuery({
    queryKey: ['public-platform'],
    queryFn: () => apiRequest<PublicPlatformInfo>('/public/platform'),
    staleTime: 5 * 60_000,
    retry: false,
  });
