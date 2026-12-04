import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { recordBallotChoices } from '../modules/analytics/analytics.service';

/**
 * The secret-ballot box (docs/DECISIONS.md D-022).
 *
 * Why it exists: if a ballot's Vote rows were written in the same transaction that consumes the voter's
 * token, Postgres would stamp both with the same transaction id (the `xmin` system column), so anyone able
 * to run SELECT on the live database could join a voter to their choices, whatever else we removed. So:
 *
 *  1. CAST (voter's transaction): the token is consumed and the ballot is put in `pending_ballots`,
 *     encrypted with a key derived from the server secret. The database alone cannot read it; the row has
 *     no voter and no timestamp. Double-vote protection stays atomic exactly as before.
 *  2. COUNT (a separate transaction): once at least BALLOT_BATCH_MIN ballots are waiting, or when the
 *     election closes, a batch is decrypted, shuffled, written as Vote rows with voterId = NULL and one
 *     shared batch time, added to the tallies, and the pending rows are deleted. Every vote in the batch
 *     shares the counting transaction's id, so no vote points back at a particular token.
 */

export const BALLOT_BATCH_MIN = 5;

export interface BallotPayload {
  referenceNumber: string;
  selections: { positionId: string; candidateIds: string[] }[];
}

const IV_LENGTH = 12;

/**
 * Derived from TOKEN_ENCRYPTION_KEY, so no new secret has to be deployed. Rotating that key while ballots
 * are waiting would make them unreadable: never rotate it during an open secret election (closing counts
 * every pending ballot first). See DEPLOYMENT notes in docs/PROGRESS.md.
 */
function ballotKey(): Buffer {
  const master = process.env.TOKEN_ENCRYPTION_KEY;
  if (!master || master.length !== 64) throw new Error('TOKEN_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(master, 'hex'), Buffer.alloc(0), Buffer.from('election-platform/ballot-box/v1'), 32));
}

export function sealBallot(ballot: BallotPayload): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', ballotKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(ballot), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export function openBallot(sealed: string): BallotPayload {
  const raw = Buffer.from(sealed, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', ballotKey(), raw.subarray(0, IV_LENGTH));
  decipher.setAuthTag(raw.subarray(IV_LENGTH, IV_LENGTH + 16));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(IV_LENGTH + 16)), decipher.final()]).toString('utf8')) as BallotPayload;
}

/** Inside the voter's cast transaction: drop the sealed ballot in the box. */
export async function enqueueBallot(tx: Prisma.TransactionClient, election: { id: string; organizationId: string }, ballot: BallotPayload): Promise<void> {
  await tx.pendingBallot.create({ data: { electionId: election.id, organizationId: election.organizationId, payload: sealBallot(ballot) } });
}

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Counts one batch inside an existing transaction.
 *  - normal: takes waiting ballots it can lock without waiting (SKIP LOCKED) and counts them only if there
 *    are at least BALLOT_BATCH_MIN of them; otherwise it leaves them in the box.
 *  - flush (closing the election): waits for any concurrent counting to finish (plain FOR UPDATE) and
 *    counts everything left, however few, so the certified result includes every ballot.
 * Returns the number of ballots counted.
 */
export async function countPendingBallots(tx: Prisma.TransactionClient, election: { id: string; organizationId: string }, opts: { flush: boolean }): Promise<number> {
  const rows = opts.flush
    ? await tx.$queryRaw<{ id: string; payload: string }[]>`SELECT id, payload FROM pending_ballots WHERE "electionId" = ${election.id} FOR UPDATE`
    : await tx.$queryRaw<{ id: string; payload: string }[]>`SELECT id, payload FROM pending_ballots WHERE "electionId" = ${election.id} FOR UPDATE SKIP LOCKED`;
  if (rows.length === 0 || (!opts.flush && rows.length < BALLOT_BATCH_MIN)) return 0;

  const ballots = shuffle(rows.map((r) => openBallot(r.payload)));
  const batchTime = new Date();
  const voteRows = shuffle(
    ballots.flatMap((b) =>
      b.selections.flatMap((s) =>
        s.candidateIds.map((candidateId) => ({
          electionId: election.id,
          organizationId: election.organizationId,
          positionId: s.positionId,
          candidateId,
          voterId: null,
          referenceNumber: b.referenceNumber,
          castAt: batchTime,
        }))
      )
    )
  );
  if (voteRows.length > 0) await tx.vote.createMany({ data: voteRows });

  // Choices go into the tallies now (participation was already counted when each ballot was cast).
  const candidateCounts = new Map<string, number>();
  const abstentions = new Map<string, number>();
  for (const b of ballots) {
    for (const s of b.selections) {
      if (s.candidateIds.length === 0) abstentions.set(s.positionId, (abstentions.get(s.positionId) ?? 0) + 1);
      for (const c of s.candidateIds) candidateCounts.set(c, (candidateCounts.get(c) ?? 0) + 1);
    }
  }
  await recordBallotChoices(tx, { candidateCounts, abstentions });

  await tx.$executeRaw`DELETE FROM pending_ballots WHERE id IN (${Prisma.join(rows.map((r) => r.id))})`;
  return ballots.length;
}

/** After a secret ballot commits: count a batch if enough are waiting. Never throws to the voter. */
export async function countIfBatchReady(election: { id: string; organizationId: string }): Promise<void> {
  try {
    const waiting = await prisma.pendingBallot.count({ where: { electionId: election.id } });
    if (waiting < BALLOT_BATCH_MIN) return;
    await prisma.$transaction((tx) => countPendingBallots(tx, election, { flush: false }), { maxWait: 20000, timeout: 30000 });
  } catch (err) {
    // The ballots stay safely in the box; the next cast or the close will count them.
    console.error('[BallotBox] batch count deferred:', err instanceof Error ? err.message : err);
  }
}
