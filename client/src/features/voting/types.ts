export type VotingTokenStatus = 'ISSUED' | 'CONSUMED' | 'REVOKED';

export interface ResolvedVotingSession {
  token: string;
  voterId: string;
  fullName: string;
  membershipNumber: string;
  status: VotingTokenStatus;
  /** When voting opens and closes (ISO strings). Missing on sessions from before this field existed. */
  election?: {
    title: string;
    status: string;
    isLocked: boolean;
    startTime: string | null;
    endTime: string | null;
    /** The organisation's own guidance for voters. */
    instructions?: string | null;
    /** What the organisation calls the voter identifier. */
    voterIdLabel?: string;
    /** A code sent to the voter's registered phone must be confirmed before the ballot opens. */
    otpRequired?: boolean;
  };
  /** Masked registered phone the code goes to (only when verification is required). */
  otpPhone?: string | null;
  /** Whose election this is. Missing on sessions stored before organisations existed. */
  organization?: { name: string; logoUrl: string | null; timeZone: string };
}

export interface BallotCandidate {
  id: string;
  name: string;
  bio: string | null;
  photoUrl: string | null;
}

export interface BallotPosition {
  id: string;
  title: string;
  description: string | null;
  maxSelections: number;
  displayOrder: number;
  candidates: BallotCandidate[];
}

export interface Ballot {
  election: { id: string; title: string; year: number; instructions?: string | null; ballotSecrecy?: 'OPEN' | 'SECRET' };
  organization?: { name: string; logoUrl: string | null };
  positions: BallotPosition[];
}

/** positionId -> selected candidateIds (empty array means the voter abstained on that position) */
export type BallotSelections = Record<string, string[]>;

export interface CastVoteResult {
  referenceNumber: string;
}
