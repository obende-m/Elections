import { Prisma } from '@prisma/client';
import { readElectionSettings } from '../../lib/electionSettings';
import { prisma } from '../../lib/prisma';
import { redactActorName } from '../../lib/audit';

/**
 * Single source of truth for every election statistic — Dashboard, Live Results, and Reports all
 * read through this file. Nothing else should query CandidateTally, PositionTally, ElectionTally,
 * ActivityBucket, or ElectionResultSnapshot directly; those tables exist only to make the reads
 * below cheap (O(candidates/positions), never O(votes)). They're kept in sync by recordVoteInTallies,
 * called from inside voting.service.ts's castVote transaction — never written anywhere else except
 * reconcileTallies' drift-repair path.
 */

type DbClient = Prisma.TransactionClient | typeof prisma;

export const CURRENT_SCHEMA_VERSION = 1;

export interface CandidateResult {
  id: string;
  name: string;
  photoUrl: string | null;
  voteCount: number;
  pct: number;
}

export interface PositionResult {
  id: string;
  title: string;
  maxSelections: number;
  abstentions: number;
  candidates: CandidateResult[];
  winner: CandidateResult | null;
  runnerUp: CandidateResult | null;
  /** True when the vote counts at the cut-off for the seat(s) are equal and above zero, so no single winner can be declared. Absent on snapshots certified before this field existed. */
  tied?: boolean;
  /** Counted ballots that chose at least one candidate for this position (counted ballots - abstentions). */
  ballotsWithChoice?: number;
  /** Position-level turnout: ballotsWithChoice as a percentage of registered voters. */
  turnoutPct?: number;
}

export interface TimelinePoint {
  hourBucket: string;
  ballotsCast: number;
  cumulativeBallotsCast: number;
  cumulativeTurnoutPct: number;
}

export interface RecentActivityEntry {
  timestamp: string;
  action: string;
  /** Redacted to null for voter-actor entries (e.g. VOTE_CAST) — individual voter identity is
   *  restricted to the Vote Records module (ELECTION_COMMITTEE/SUPER_ADMIN only, itself audit-logged
   *  on every read); the Dashboard is visible to every admin role, so it never gets a voter's name. */
  actorName: string | null;
  targetType: string | null;
}

/** Voting-link accounting: how many links were generated, used, voided and are still waiting. */
export interface LinkStats {
  /** Every link ever generated for this election (including voided ones). */
  generated: number;
  /** Links that were used to cast a ballot. */
  used: number;
  /** Live links that have not been used yet. */
  awaiting: number;
  /** Links voided: replaced by a newer link, revoked, or superseded when the voter voted. */
  voided: number;
  /** Links generated as a replacement for an earlier one. */
  reissued: number;
  /** Registered voters who have been issued at least one link / none at all. */
  votersWithLink: number;
  votersWithoutLink: number;
  /** used / generated, as a percentage. */
  usedPct: number;
}

export interface ElectionAnalytics {
  schemaVersion: number;
  election: {
    id: string;
    title: string;
    year: number;
    status: string;
    startTime: string | null;
    endTime: string | null;
  };
  registeredVoters: number;
  /** Registered voters who are active, i.e. allowed to vote. Absent on snapshots certified before this field existed. */
  eligibleVoters?: number;
  /** Active voters who have not voted. Absent on older snapshots. */
  eligibleNotVoted?: number;
  ballotsCast: number;
  /** Registered voters who never cast a ballot at all (distinct from a position-level abstention). */
  abstainedVoters: number;
  turnoutPct: number;
  /** Absent on snapshots certified before link accounting existed. */
  links?: LinkStats;
  positions: PositionResult[];
  timeline: TimelinePoint[];
  recentActivity: RecentActivityEntry[];
  /** OPEN or SECRET (absent on snapshots certified before secret ballots existed: those were OPEN). */
  ballotSecrecy?: 'OPEN' | 'SECRET';
  /** Secret ballots cast but not yet counted (they are counted in batches; always 0 once certified). */
  pendingBallots?: number;
  /** Present only when this payload came from a certified snapshot (closed/archived elections). */
  certifiedAt: string | null;
  certifiedById: string | null;
}

const RECENT_ACTIVITY_ACTIONS = [
  'VOTE_CAST',
  'TOKEN_ISSUED',
  'TOKEN_REPLACEMENT_ISSUED',
  'VOTER_IMPORT_COMPLETED',
  'ELECTION_OPENED',
  'ELECTION_PAUSED',
  'ELECTION_RESUMED',
  'ELECTION_CLOSED',
  'ELECTION_LOCKED',
  'ELECTION_UNLOCKED',
];

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function startOfHour(date: Date): Date {
  const bucket = new Date(date);
  bucket.setMinutes(0, 0, 0);
  return bucket;
}

async function computeLiveAnalytics(electionId: string, db: DbClient = prisma): Promise<ElectionAnalytics> {
  const election = await db.election.findUniqueOrThrow({ where: { id: electionId } });
  const ballotSecrecy = readElectionSettings(election.settings).ballotSecrecy;
  const pendingBallots = ballotSecrecy === 'SECRET' ? await db.pendingBallot.count({ where: { electionId } }) : 0;

  const [registeredVoters, electionTally, positions, activityBuckets, recentLogs, tokenGroups, reissued, votersWithLink, eligibleVoters, eligibleNotVoted] = await Promise.all([
    db.voter.count({ where: { electionId } }),
    db.electionTally.findUnique({ where: { electionId } }),
    db.position.findMany({
      where: { electionId },
      orderBy: { displayOrder: 'asc' },
      include: {
        tally: true,
        candidates: { orderBy: { displayOrder: 'asc' }, include: { tally: true } },
      },
    }),
    db.activityBucket.findMany({ where: { electionId }, orderBy: { hourBucket: 'asc' } }),
    db.auditLog.findMany({
      where: { electionId, action: { in: RECENT_ACTIVITY_ACTIONS } },
      orderBy: { timestamp: 'desc' },
      take: 10,
    }),
    db.votingToken.groupBy({ by: ['status'], where: { electionId }, _count: { _all: true } }),
    db.votingToken.count({ where: { electionId, replacesTokenId: { not: null } } }),
    db.voter.count({ where: { electionId, tokens: { some: {} } } }),
    db.voter.count({ where: { electionId, isActive: true } }),
    db.voter.count({ where: { electionId, isActive: true, votingStatus: { not: 'VOTED' } } }),
  ]);

  const tokenCount = (status: 'ISSUED' | 'CONSUMED' | 'REVOKED') => tokenGroups.find((g) => g.status === status)?._count._all ?? 0;
  const generated = tokenCount('ISSUED') + tokenCount('CONSUMED') + tokenCount('REVOKED');
  const links: LinkStats = {
    generated,
    used: tokenCount('CONSUMED'),
    awaiting: tokenCount('ISSUED'),
    voided: tokenCount('REVOKED'),
    reissued,
    votersWithLink,
    votersWithoutLink: Math.max(registeredVoters - votersWithLink, 0),
    usedPct: generated > 0 ? round2((tokenCount('CONSUMED') / generated) * 100) : 0,
  };

  const ballotsCast = electionTally?.ballotsCast ?? 0;
  const turnoutPct = registeredVoters > 0 ? round2((ballotsCast / registeredVoters) * 100) : 0;
  const abstainedVoters = Math.max(registeredVoters - ballotsCast, 0);

  const positionResults: PositionResult[] = positions.map((position) => {
    const candidates: CandidateResult[] = position.candidates.map((c) => {
      const voteCount = c.tally?.voteCount ?? 0;
      return {
        id: c.id,
        name: c.name,
        photoUrl: c.photoUrl,
        voteCount,
        pct: ballotsCast > 0 ? round2((voteCount / ballotsCast) * 100) : 0,
      };
    });
    // Deterministic order: votes desc, then display order (candidates are already in displayOrder, sort is stable).
    const ranked = [...candidates].sort((a, b) => b.voteCount - a.voteCount);
    // Seats = maxSelections: a tie matters when the candidate in the last seat has the same count as the first one outside.
    const seats = Math.max(1, position.maxSelections);
    const lastIn = ranked[seats - 1];
    const firstOut = ranked[seats];
    const tied = !!lastIn && !!firstOut && lastIn.voteCount > 0 && lastIn.voteCount === firstOut.voteCount;
    return {
      id: position.id,
      title: position.title,
      maxSelections: position.maxSelections,
      abstentions: position.tally?.abstentions ?? 0,
      candidates,
      winner: ranked[0] ?? null,
      runnerUp: ranked[1] ?? null,
      tied,
    };
  });

  let cumulative = 0;
  const timeline: TimelinePoint[] = activityBuckets.map((bucket) => {
    cumulative += bucket.ballotsCast;
    return {
      hourBucket: bucket.hourBucket.toISOString(),
      ballotsCast: bucket.ballotsCast,
      cumulativeBallotsCast: cumulative,
      cumulativeTurnoutPct: registeredVoters > 0 ? round2((cumulative / registeredVoters) * 100) : 0,
    };
  });

  const recentActivity: RecentActivityEntry[] = recentLogs.map((log) => ({
    timestamp: log.timestamp.toISOString(),
    action: log.action,
    actorName: redactActorName(log.actorName, log.actorRole),
    targetType: log.targetType,
  }));

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    election: {
      id: election.id,
      title: election.title,
      year: election.year,
      status: election.status,
      startTime: election.startTime?.toISOString() ?? null,
      endTime: election.endTime?.toISOString() ?? null,
    },
    registeredVoters,
    eligibleVoters,
    eligibleNotVoted,
    ballotsCast,
    abstainedVoters,
    turnoutPct,
    links,
    ballotSecrecy,
    pendingBallots,
    positions: withPositionTurnout(positionResults, registeredVoters, ballotsCast - pendingBallots),
    timeline,
    recentActivity,
    certifiedAt: null,
    certifiedById: null,
  };
}

/**
 * Position-level turnout from figures every payload already has (abstentions are recorded per ballot), so
 * results certified before these fields existed get them on read without their stored snapshot changing.
 */
function withPositionTurnout(positions: PositionResult[], registeredVoters: number, countedBallots: number): PositionResult[] {
  return positions.map((p) => {
    if (p.ballotsWithChoice !== undefined && p.turnoutPct !== undefined) return p;
    const ballotsWithChoice = Math.max(countedBallots - p.abstentions, 0);
    return { ...p, ballotsWithChoice, turnoutPct: registeredVoters > 0 ? round2((ballotsWithChoice / registeredVoters) * 100) : 0 };
  });
}

async function writeSnapshot(db: DbClient, electionId: string, certifiedById: string | null): Promise<ElectionAnalytics> {
  const analytics = await computeLiveAnalytics(electionId, db);
  await db.electionResultSnapshot.upsert({
    where: { electionId },
    create: {
      electionId,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      data: analytics as unknown as Prisma.InputJsonValue,
      certifiedById,
    },
    update: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      data: analytics as unknown as Prisma.InputJsonValue,
    },
  });
  return analytics;
}

/** Called from inside closeElection's transaction — computes and freezes the final analytics payload. certifiedById is null for system-triggered (scheduled) closes. */
export async function certifyElectionResults(tx: Prisma.TransactionClient, electionId: string, certifiedById: string | null): Promise<void> {
  await writeSnapshot(tx, electionId, certifiedById);
}

/**
 * Recomputes CandidateTally/ElectionTally/ActivityBucket from raw Vote rows and overwrites them —
 * a drift-repair safety net (see server/prisma migrations for the equivalent one-time backfill).
 * PositionTally abstentions can only be reconciled for maxSelections = 1 positions; a multi-select
 * position's true abstention count isn't derivable from Vote rows alone (see schema.prisma comment).
 */
export async function reconcileTallies(electionId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const election = await tx.election.findUniqueOrThrow({ where: { id: electionId }, select: { settings: true } });
    const secret = readElectionSettings(election.settings).ballotSecrecy === 'SECRET';
    const candidates = await tx.candidate.findMany({ where: { electionId }, select: { id: true } });
    const voteCounts = await tx.vote.groupBy({ by: ['candidateId'], where: { electionId }, _count: { _all: true } });
    const candidateCountMap = new Map(voteCounts.map((v) => [v.candidateId, v._count._all]));
    for (const candidate of candidates) {
      await tx.candidateTally.update({
        where: { candidateId: candidate.id },
        data: { voteCount: candidateCountMap.get(candidate.id) ?? 0 },
      });
    }

    const ballotGroups = await tx.vote.groupBy({ by: ['referenceNumber'], where: { electionId }, _min: { castAt: true } });
    // Counted ballots that chose nobody leave no Vote row, so secret elections keep their counted-ballot
    // total from the tally itself; uncounted ballots still in the box are part of ballots cast either way.
    const pending = secret ? await tx.pendingBallot.count({ where: { electionId } }) : 0;
    const existingTally = await tx.electionTally.findUnique({ where: { electionId } });
    const countedBallots = secret ? Math.max((existingTally?.ballotsCast ?? 0) - pending, ballotGroups.length) : ballotGroups.length;
    const ballotsCast = countedBallots + pending;
    const lastVoteAt = ballotGroups.reduce<Date | null>((max, g) => {
      const at = g._min.castAt;
      return at && (!max || at > max) ? at : max;
    }, null);

    await tx.electionTally.upsert({
      where: { electionId },
      create: { electionId, ballotsCast, lastVoteAt },
      // Secret votes carry only their batch time, so the real last-vote time is kept, not recomputed.
      update: secret ? { ballotsCast } : { ballotsCast, lastVoteAt },
    });

    const positions = await tx.position.findMany({ where: { electionId }, select: { id: true, maxSelections: true } });
    for (const position of positions) {
      if (position.maxSelections !== 1) continue;
      const positionVotes = await tx.vote.count({ where: { electionId, positionId: position.id } });
      await tx.positionTally.update({
        where: { positionId: position.id },
        data: { abstentions: Math.max(countedBallots - positionVotes, 0) },
      });
    }

    // Hourly activity can only be rebuilt from open-ballot votes (secret votes carry their batch time, not
    // their cast time); secret elections keep the buckets recorded at cast time.
    if (secret) return;
    const bucketCounts = new Map<string, number>();
    for (const g of ballotGroups) {
      const at = g._min.castAt;
      if (!at) continue;
      const key = startOfHour(at).toISOString();
      bucketCounts.set(key, (bucketCounts.get(key) ?? 0) + 1);
    }
    await tx.activityBucket.deleteMany({ where: { electionId } });
    if (bucketCounts.size > 0) {
      await tx.activityBucket.createMany({
        data: Array.from(bucketCounts.entries()).map(([iso, count]) => ({
          electionId,
          hourBucket: new Date(iso),
          ballotsCast: count,
        })),
      });
    }
  });
}

/**
 * Participation half of a ballot: one more ballot cast, in this hour. Recorded in the voter's own
 * transaction for both ballot modes (it reveals that someone voted, never what they chose).
 */
export async function recordBallotParticipation(tx: Prisma.TransactionClient, electionId: string, castAt: Date): Promise<void> {
  await tx.electionTally.upsert({
    where: { electionId },
    create: { electionId, ballotsCast: 1, lastVoteAt: castAt },
    update: { ballotsCast: { increment: 1 }, lastVoteAt: castAt },
  });

  const hourBucket = startOfHour(castAt);
  await tx.activityBucket.upsert({
    where: { electionId_hourBucket: { electionId, hourBucket } },
    create: { electionId, hourBucket, ballotsCast: 1 },
    update: { ballotsCast: { increment: 1 } },
  });
}

/**
 * Choices half: candidate votes and position abstentions. For open ballots this runs in the voter's
 * transaction; for secret ballots only in the ballot box's counting batch (lib/ballotBox.ts).
 *
 * One set-based raw UPDATE per table (not a per-candidate loop in app code): looping individual updates in
 * iteration order risks a lock-ordering deadlock when two concurrent transactions touch an overlapping set
 * of rows in a different order. A single statement lets Postgres take the row locks in its own order.
 */
export async function recordBallotChoices(
  tx: Prisma.TransactionClient,
  params: { candidateCounts: Map<string, number>; abstentions: Map<string, number> }
): Promise<void> {
  if (params.candidateCounts.size > 0) {
    const rows = Prisma.join([...params.candidateCounts].map(([id, n]) => Prisma.sql`(${id}, ${n}::int)`));
    await tx.$executeRaw`UPDATE candidate_tallies t SET "voteCount" = t."voteCount" + v.n, "updatedAt" = NOW() FROM (VALUES ${rows}) AS v(id, n) WHERE t."candidateId" = v.id`;
  }
  if (params.abstentions.size > 0) {
    const rows = Prisma.join([...params.abstentions].map(([id, n]) => Prisma.sql`(${id}, ${n}::int)`));
    await tx.$executeRaw`UPDATE position_tallies t SET "abstentions" = t."abstentions" + v.n FROM (VALUES ${rows}) AS v(id, n) WHERE t."positionId" = v.id`;
  }
}

/** Open-ballot path, unchanged in effect: choices and participation together, in castVote's transaction. */
export async function recordVoteInTallies(
  tx: Prisma.TransactionClient,
  electionId: string,
  params: { candidateIds: string[]; abstainedPositionIds: string[]; castAt: Date }
): Promise<void> {
  const candidateCounts = new Map<string, number>();
  for (const id of params.candidateIds) candidateCounts.set(id, (candidateCounts.get(id) ?? 0) + 1);
  const abstentions = new Map<string, number>();
  for (const id of params.abstainedPositionIds) abstentions.set(id, (abstentions.get(id) ?? 0) + 1);
  await recordBallotChoices(tx, { candidateCounts, abstentions });
  await recordBallotParticipation(tx, electionId, params.castAt);
}

/**
 * The one read path every consumer (Dashboard, Results, Reports) goes through. Active/draft/paused
 * elections always compute live from the tally tables. Closed/archived elections read the frozen
 * certified snapshot when one exists at the current schema version; otherwise (an election closed
 * before this feature existed, or a schema version bump) they compute live once and lazily (re)certify
 * — safe because votes are immutably locked at that point, so the numbers can't have changed.
 */
export async function getElectionAnalytics(electionId: string): Promise<ElectionAnalytics> {
  const election = await prisma.election.findUniqueOrThrow({ where: { id: electionId } });

  if (election.status !== 'CLOSED' && election.status !== 'ARCHIVED') {
    return computeLiveAnalytics(electionId);
  }

  const snapshot = await prisma.electionResultSnapshot.findUnique({ where: { electionId } });
  if (snapshot && snapshot.schemaVersion === CURRENT_SCHEMA_VERSION) {
    const data = snapshot.data as unknown as ElectionAnalytics;
    const counted = data.ballotsCast - (data.pendingBallots ?? 0);
    return { ...data, positions: withPositionTurnout(data.positions, data.registeredVoters, counted), certifiedAt: snapshot.certifiedAt.toISOString(), certifiedById: snapshot.certifiedById };
  }

  const analytics = await writeSnapshot(prisma, electionId, snapshot?.certifiedById ?? null);
  const refreshed = await prisma.electionResultSnapshot.findUniqueOrThrow({ where: { electionId } });
  return { ...analytics, certifiedAt: refreshed.certifiedAt.toISOString(), certifiedById: refreshed.certifiedById };
}
