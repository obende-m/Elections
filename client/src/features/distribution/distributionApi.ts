import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../lib/apiClient';
import { electionPath } from '../../lib/workspace';

/** No type in this module has a field for a link or a token: the server never sends one (D-007). */
export type Channel = 'SMS' | 'WHATSAPP' | 'EMAIL';
export type Audience = 'NOT_SENT' | 'NOT_VOTED' | 'SELECTED';
export type RecipientStatus = 'QUEUED' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED';

export const CHANNEL_LABEL: Record<Channel, string> = { SMS: 'SMS', WHATSAPP: 'WhatsApp', EMAIL: 'Email' };

export interface ChannelStatus {
  channel: Channel;
  available: boolean;
  provider: string | null;
  mode: string | null;
  /** Who recipients see as the sender (email). */
  sender?: string | null;
  /** Why the channel is unavailable for this organisation, when known. */
  problem?: string | null;
  /** Emails left today on the sending account, when its daily limit is known. */
  remainingToday?: number | null;
  /** The account is paused until then (daily limit reached). */
  pausedUntil?: string | null;
}

export interface CampaignTotals {
  total: number;
  QUEUED: number;
  SENDING: number;
  SENT: number;
  FAILED: number;
  SKIPPED: number;
  DELIVERED: number;
}

export interface Campaign {
  id: string;
  kind: 'INVITE' | 'REMINDER';
  audience: Audience;
  channels: Channel[];
  status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
  createdByName: string | null;
  createdAt: string;
  completedAt: string | null;
  totals: CampaignTotals;
}

export interface Recipient {
  id: string;
  voterId: string;
  fullName: string;
  membershipNumber: string;
  phone: string | null;
  email: string | null;
  hasVoted: boolean;
  status: RecipientStatus;
  reason: string | null;
  attempts: number;
  lastAttemptAt: string | null;
  deliveredAt: string | null;
  messages: { channel: Channel; status: string; provider: string | null; to: string | null; errorCode: string | null; sentAt: string; updatedAt: string }[];
}

export interface CampaignInput {
  audience: Audience;
  channels: Channel[];
  voterIds?: string[];
}

export interface Preview {
  kind: 'INVITE' | 'REMINDER';
  considered: number;
  willSend: number;
  skipped: Record<string, number>;
  byChannel: Partial<Record<Channel, number>>;
  email: { available: boolean; sender: string | null; mode: 'PLATFORM' | 'OWN_RESEND'; problem: string | null; remainingToday: number | null; pausedUntil: string | null } | null;
}

export const distributionApi = {
  channels: () => apiRequest<{ channels: ChannelStatus[] }>(electionPath('/distribution/channels')),
  preview: (input: CampaignInput) => apiRequest<Preview>(electionPath('/distribution/preview'), { method: 'POST', body: input }),
  campaigns: () => apiRequest<{ campaigns: Campaign[] }>(electionPath('/distribution/campaigns')),
  campaign: (id: string, status?: RecipientStatus, page = 1) =>
    apiRequest<{ campaign: Campaign; recipients: Recipient[]; total: number; page: number; pageSize: number }>(
      electionPath(`/distribution/campaigns/${id}?page=${page}&pageSize=50${status ? `&status=${status}` : ''}`)
    ),
  create: (input: CampaignInput) => apiRequest<{ campaign: Campaign }>(electionPath('/distribution/campaigns'), { method: 'POST', body: input }),
  retry: (id: string) => apiRequest<{ requeued: number }>(electionPath(`/distribution/campaigns/${id}/retry`), { method: 'POST' }),
  cancel: (id: string) => apiRequest<{ notSent: number }>(electionPath(`/distribution/campaigns/${id}/cancel`), { method: 'POST' }),
};

const KEY = 'distribution';

export const useChannels = () => useQuery({ queryKey: [KEY, 'channels'], queryFn: distributionApi.channels });

/** Polls while any send is still in progress, so progress bars move on their own. */
export function useCampaigns() {
  return useQuery({
    queryKey: [KEY, 'campaigns'],
    queryFn: distributionApi.campaigns,
    refetchInterval: (q) => (q.state.data?.campaigns.some((c) => c.status === 'ACTIVE') ? 3000 : false),
  });
}

export function useCampaign(id: string | null, status?: RecipientStatus, page = 1) {
  return useQuery({
    queryKey: [KEY, 'campaign', id, status, page],
    queryFn: () => distributionApi.campaign(id!, status, page),
    enabled: Boolean(id),
    refetchInterval: (q) => (q.state.data?.campaign.status === 'ACTIVE' ? 3000 : false),
  });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: [KEY] }), qc.invalidateQueries({ queryKey: ['voters'] })]);
}

export function useCreateCampaign() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: distributionApi.create, onSuccess: invalidate });
}

export function useRetryCampaign() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: distributionApi.retry, onSuccess: invalidate });
}

export function useCancelCampaign() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: distributionApi.cancel, onSuccess: invalidate });
}
