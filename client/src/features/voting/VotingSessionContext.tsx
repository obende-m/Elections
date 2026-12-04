import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import type { Ballot, BallotSelections, ResolvedVotingSession } from './types';

const STORAGE_KEY = 'ida_voting_session';

interface StoredState {
  session: ResolvedVotingSession | null;
  ballot: Ballot | null;
  selections: BallotSelections;
  referenceNumber: string | null;
  /** Phone-verification grant for this link (short-lived; the server checks it on ballot and cast). */
  ballotGrant: { value: string; expiresAt: number } | null;
}

const EMPTY_STATE: StoredState = { session: null, ballot: null, selections: {}, referenceNumber: null, ballotGrant: null };

interface VotingSessionContextValue extends StoredState {
  setSession: (session: ResolvedVotingSession) => void;
  setBallot: (ballot: Ballot) => void;
  setSelection: (positionId: string, candidateIds: string[]) => void;
  setReferenceNumber: (referenceNumber: string) => void;
  setBallotGrant: (grant: { value: string; expiresAt: number } | null) => void;
  clearSession: () => void;
}

const VotingSessionContext = createContext<VotingSessionContextValue | null>(null);

function readStoredState(): StoredState {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? { ...EMPTY_STATE, ...(JSON.parse(raw) as Partial<StoredState>) } : EMPTY_STATE;
  } catch {
    return EMPTY_STATE;
  }
}

/**
 * Carries the identity resolved from a voter's personal /vote/:token link, their fetched ballot,
 * and their in-progress selections across the verify -> select -> review -> success screens.
 * Backed by sessionStorage so a browser refresh mid-vote doesn't lose the voter's place.
 */
export function VotingSessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StoredState>(readStoredState);

  // Functional updates: two setters called back to back (grant, then ballot) must both survive.
  const persist = useCallback((update: (prev: StoredState) => StoredState) => {
    setState((prev) => {
      const next = update(prev);
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* storage blocked: the session simply is not kept across a refresh */
      }
      return next;
    });
  }, []);

  const setSession = useCallback(
    (session: ResolvedVotingSession) => persist(() => ({ ...EMPTY_STATE, session })),
    [persist]
  );

  const setBallot = useCallback((ballot: Ballot) => persist((prev) => ({ ...prev, ballot })), [persist]);

  const setSelection = useCallback(
    (positionId: string, candidateIds: string[]) =>
      persist((prev) => ({ ...prev, selections: { ...prev.selections, [positionId]: candidateIds } })),
    [persist]
  );

  const setReferenceNumber = useCallback((referenceNumber: string) => persist((prev) => ({ ...prev, referenceNumber })), [persist]);

  const setBallotGrant = useCallback((ballotGrant: StoredState['ballotGrant']) => persist((prev) => ({ ...prev, ballotGrant })), [persist]);

  const clearSession = useCallback(() => {
    sessionStorage.removeItem(STORAGE_KEY);
    setState(EMPTY_STATE);
  }, []);

  return (
    <VotingSessionContext.Provider value={{ ...state, setSession, setBallot, setSelection, setReferenceNumber, setBallotGrant, clearSession }}>
      {children}
    </VotingSessionContext.Provider>
  );
}

export function useVotingSession(): VotingSessionContextValue {
  const ctx = useContext(VotingSessionContext);
  if (!ctx) throw new Error('useVotingSession must be used within a VotingSessionProvider');
  return ctx;
}

/** The organisation running the voter's election, with neutral wording when it is not known yet. */
export function useVoterOrganization() {
  const { session } = useVotingSession();
  const org = session?.organization;
  return {
    name: org?.name ?? null,
    logoUrl: org?.logoUrl ?? null,
    timeZone: org?.timeZone ?? 'UTC',
    /** e.g. "the Hillside Secondary School electoral committee" or "your electoral committee". */
    committee: org?.name ? `the ${org.name} electoral committee` : 'your electoral committee',
  };
}

/** The grant if it is still valid (with a minute's margin), else null: the voter must verify again. */
export function currentGrant(grant: { value: string; expiresAt: number } | null): string | null {
  return grant && grant.expiresAt - 60_000 > Date.now() ? grant.value : null;
}
