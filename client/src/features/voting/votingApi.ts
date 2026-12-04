import { apiRequest } from '../../lib/apiClient';
import type { Ballot, BallotSelections, CastVoteResult, ResolvedVotingSession } from './types';

export const votingApi = {
  resolveToken: (token: string) =>
    apiRequest<Omit<ResolvedVotingSession, 'token'>>(`/voters/token/${encodeURIComponent(token)}/resolve`),
  /** `grant` proves phone verification when the election requires it (header, never in the URL). */
  getBallot: (token: string, grant?: string | null) =>
    apiRequest<Ballot>(`/voting/ballot/${encodeURIComponent(token)}`, { headers: grant ? { 'X-Ballot-Access': grant } : undefined }),
  castVote: (token: string, selections: BallotSelections, grant?: string | null) =>
    apiRequest<CastVoteResult>(`/voting/cast/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: grant ? { 'X-Ballot-Access': grant } : undefined,
      body: { selections: Object.entries(selections).map(([positionId, candidateIds]) => ({ positionId, candidateIds })) },
    }),
  sendCode: (token: string) =>
    apiRequest<{ sentTo: string | null; expiresInSeconds: number; resendInSeconds: number; sendsLeftToday: number }>(`/voting/otp/${encodeURIComponent(token)}/send`, { method: 'POST' }),
  verifyCode: (token: string, code: string) =>
    apiRequest<{ grant: string; expiresInSeconds: number }>(`/voting/otp/${encodeURIComponent(token)}/verify`, { method: 'POST', body: { code } }),
};
