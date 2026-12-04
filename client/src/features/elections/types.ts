export type ElectionStatus = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'CLOSED' | 'ARCHIVED';

/** Mirrors server/src/lib/electionSettings.ts (always returned normalised by the API). */
export type BallotSecrecy = 'SECRET' | 'OPEN';

export interface ElectionSettings {
  /** SECRET: votes never name the voter and are counted in batches. Frozen once voting starts. */
  ballotSecrecy: BallotSecrecy;
  /** SMS: voters confirm a code sent to their registered phone before the ballot opens. */
  otpMode: 'OFF' | 'SMS';
  receiptPrefix: string;
  voterInstructions: string | null;
  voterIdLabel: string;
  /** null = the grouping field is hidden. */
  voterGroupLabel: string | null;
}

export const DEFAULT_ELECTION_SETTINGS: ElectionSettings = { ballotSecrecy: 'OPEN', otpMode: 'OFF', receiptPrefix: 'VOTE', voterInstructions: null, voterIdLabel: 'Membership number', voterGroupLabel: null };

export interface Election {
  id: string;
  title: string;
  year: number;
  description: string | null;
  startTime: string | null;
  endTime: string | null;
  status: ElectionStatus;
  isLocked: boolean;
  lockedAt: string | null;
  lockedBy: { id: string; fullName: string } | null;
  unlockedAt: string | null;
  unlockedBy: { id: string; fullName: string } | null;
  _count?: { positions: number; voters: number };
  settings: ElectionSettings;
}

export interface ElectionFormValues {
  title: string;
  year: number;
  description?: string;
  /** ISO-8601 UTC string; null (or empty) clears the scheduled time. */
  startTime?: string | null;
  endTime?: string | null;
  settings?: Partial<ElectionSettings>;
}

/** A row of the organisation's election list (GET /orgs/:orgId/elections). */
export interface ElectionSummary {
  id: string;
  title: string;
  year: number;
  status: ElectionStatus;
  isLocked: boolean;
  startTime: string | null;
  endTime: string | null;
  createdAt: string;
  _count: { positions: number; voters: number };
  ballotSecrecy: BallotSecrecy;
}
