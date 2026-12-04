import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { electionsApi } from './electionsApi';
import { electionPath } from '../../lib/workspace';
import { DEFAULT_ELECTION_SETTINGS, type ElectionSettings } from './types';
import type { ElectionFormValues } from './types';

const ELECTION_KEY = 'current-election';

export function useCurrentElection() {
  // Keyed by the election's own path: the sidebar card outlives page remounts, so it must never show a previous election.
  return useQuery({ queryKey: [ELECTION_KEY, electionPath('')], queryFn: electionsApi.getCurrent });
}

function useInvalidateElection() {
  const queryClient = useQueryClient();
  return () => Promise.all([
    queryClient.invalidateQueries({ queryKey: [ELECTION_KEY] }),
    // the workspace's election list shows status too
    queryClient.invalidateQueries({ queryKey: ['org-elections'] }),
  ]);
}

export function useUpdateElection() {
  const invalidate = useInvalidateElection();
  return useMutation({ mutationFn: (data: Partial<ElectionFormValues>) => electionsApi.update(data), onSuccess: invalidate });
}

export function useOpenElection() {
  const invalidate = useInvalidateElection();
  return useMutation({ mutationFn: electionsApi.open, onSuccess: invalidate });
}

export function usePauseElection() {
  const invalidate = useInvalidateElection();
  return useMutation({ mutationFn: electionsApi.pause, onSuccess: invalidate });
}

export function useResumeElection() {
  const invalidate = useInvalidateElection();
  return useMutation({ mutationFn: electionsApi.resume, onSuccess: invalidate });
}

export function useCloseElection() {
  const invalidate = useInvalidateElection();
  return useMutation({ mutationFn: electionsApi.close, onSuccess: invalidate });
}

export function useArchiveElection() {
  const invalidate = useInvalidateElection();
  return useMutation({ mutationFn: electionsApi.archive, onSuccess: invalidate });
}

export function useLockElection() {
  const invalidate = useInvalidateElection();
  return useMutation({ mutationFn: electionsApi.lock, onSuccess: invalidate });
}

export function useUnlockElection() {
  const invalidate = useInvalidateElection();
  return useMutation({ mutationFn: electionsApi.unlock, onSuccess: invalidate });
}

/** The current election's settings (labels, receipt prefix…), with safe defaults while loading. */
export function useElectionSettings(): ElectionSettings {
  const { data } = useCurrentElection();
  return data?.election.settings ?? DEFAULT_ELECTION_SETTINGS;
}

export function useDuplicateElection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { electionId: string; orgId: string; title: string; year?: number; includeVoters: boolean }) =>
      electionsApi.duplicate(input.orgId, input.electionId, { title: input.title, year: input.year, includeVoters: input.includeVoters }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['org-elections'] }),
  });
}
