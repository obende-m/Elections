import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, apiUpload } from '../../lib/apiClient';
import { orgPath } from '../../lib/workspace';
import { useAuth } from '../auth/AuthContext';

export interface OrganizationProfile {
  id: string;
  slug: string;
  name: string;
  type: string;
  status: string;
  description: string | null;
  logoUrl: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  address: string | null;
  registrationNumber: string | null;
  timezone: string;
  defaultCountryCode: string | null;
  createdAt: string;
}

/** Billing placeholder (no charging exists yet): the organisation's plan. */
export interface OrganizationPlan {
  code: string;
  name: string;
  status: string;
  isDefault: boolean;
}

export type OrganizationUpdate = Partial<Pick<OrganizationProfile, 'name' | 'description' | 'contactEmail' | 'contactPhone' | 'website' | 'address' | 'registrationNumber' | 'timezone' | 'defaultCountryCode'>>;

const KEY = 'organization-profile';

export function useOrganizationProfile() {
  return useQuery({
    queryKey: [KEY],
    queryFn: () => apiRequest<{ organization: OrganizationProfile; plan: OrganizationPlan | null }>(orgPath()),
  });
}

/** After a change, refresh the profile here and the signed-in summary (name and logo in the workspace chrome). */
function useOnProfileChanged() {
  const queryClient = useQueryClient();
  const { refreshUser } = useAuth();
  return (organization: OrganizationProfile) => {
    queryClient.setQueryData([KEY], (prev: { plan?: OrganizationPlan | null } | undefined) => ({ ...prev, organization }));
    void refreshUser();
  };
}

export function useUpdateOrganization() {
  const onChanged = useOnProfileChanged();
  return useMutation({
    mutationFn: (body: OrganizationUpdate) => apiRequest<{ organization: OrganizationProfile }>(orgPath(), { method: 'PATCH', body }),
    onSuccess: ({ organization }) => onChanged(organization),
  });
}

export function useUploadLogo() {
  const onChanged = useOnProfileChanged();
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('logo', file);
      return apiUpload<{ organization: OrganizationProfile }>(orgPath('/logo'), form);
    },
    onSuccess: ({ organization }) => onChanged(organization),
  });
}

export function useRemoveLogo() {
  const onChanged = useOnProfileChanged();
  return useMutation({
    mutationFn: () => apiRequest<{ organization: OrganizationProfile }>(orgPath('/logo'), { method: 'DELETE' }),
    onSuccess: ({ organization }) => onChanged(organization),
  });
}
