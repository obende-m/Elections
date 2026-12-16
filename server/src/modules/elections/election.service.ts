import type { Election } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { writeAuditLog } from '../../lib/audit';
import { assertElectionNotLocked } from '../../lib/electionLock';
import { certifyElectionResults } from '../analytics/analytics.service';
import type { Actor } from '../../lib/actor';
import type { DuplicateElectionInput, UpdateElectionInput, UpsertElectionInput } from './election.validation';
import { defaultReceiptPrefix, electionSettingsSchema, readElectionSettings } from '../../lib/electionSettings';
import { copyCandidatePhoto, storageConfigured } from '../../lib/storage';
import { countPendingBallots } from '../../lib/ballotBox';
import { providerFor } from '../../lib/messaging';
import { voterPhoneKey } from '../../lib/phoneKey';

/**
 * Every function here receives an election already resolved inside the caller's organisation
 * (resolveElection in modules/organizations/org.middleware.ts), never an id taken from user input.
 */

const LIST_SELECT = {
  id: true,
  title: true,
  year: true,
  status: true,
  isLocked: true,
  startTime: true,
  endTime: true,
  createdAt: true,
  settings: true,
  _count: { select: { positions: true, voters: true } },
} as const;

/** Every election of one organisation, newest first, with its ballot mode (raw settings are not exposed here). */
export async function listElections(organizationId: string) {
  const rows = await prisma.election.findMany({ where: { organizationId }, orderBy: { createdAt: 'desc' }, select: LIST_SELECT });
  return rows.map(({ settings, ...e }) => ({ ...e, ballotSecrecy: readElectionSettings(settings).ballotSecrecy }));
}

export async function createElection(organization: { id: string; name: string }, input: UpsertElectionInput, actor: Actor, req?: import('express').Request) {
  const organizationId = organization.id;
  if (input.startTime && input.endTime && input.endTime <= input.startTime) {
    throw new AppError('The end time must be after the start time.', 400);
  }
  const election = await prisma.election.create({
    data: {
      organizationId,
      title: input.title,
      year: input.year,
      description: input.description || null,
      startTime: input.startTime ?? null,
      endTime: input.endTime ?? null,
      status: 'DRAFT',
      // New elections are secret-ballot unless the organisation chooses otherwise (D-011).
      settings: electionSettingsSchema.parse({ receiptPrefix: defaultReceiptPrefix(organization.name), ballotSecrecy: 'SECRET' }),
    },
  });
  await writeAuditLog({
    action: 'ELECTION_CREATED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    metadata: { title: election.title, year: election.year },
    req,
  });
  return election;
}

export async function getElectionDetail(electionId: string) {
  const election = await prisma.election.findUniqueOrThrow({
    where: { id: electionId },
    include: {
      lockedBy: { select: { id: true, fullName: true } },
      unlockedBy: { select: { id: true, fullName: true } },
      _count: { select: { positions: true, voters: true } },
    },
  });
  // Always the normalised, typed settings: older or partial JSON never reaches a client.
  return { ...election, settings: readElectionSettings(election.settings) };
}

export async function updateElection(election: Election, input: UpdateElectionInput, actor: Actor, req?: import('express').Request) {
  await assertElectionNotLocked(election.id);
  if (election.status === 'CLOSED' || election.status === 'ARCHIVED') {
    throw new AppError('A closed election can no longer be edited.', 409);
  }
  const nextStart = input.startTime !== undefined ? input.startTime : election.startTime;
  const nextEnd = input.endTime !== undefined ? input.endTime : election.endTime;
  if (nextStart && nextEnd && nextEnd <= nextStart) {
    throw new AppError('The end time must be after the start time.', 400);
  }
  if (input.endTime && election.status === 'ACTIVE' && input.endTime <= new Date()) {
    throw new AppError('The end time must be in the future for an election that is already open. Use "Close Election" to end it now.', 400);
  }

  let nextSettings: ReturnType<typeof readElectionSettings> | null = null;
  if (input.settings && Object.keys(input.settings).length > 0) {
    const current = readElectionSettings(election.settings);
    // Receipts already handed to voters carry the old prefix, so it is frozen once voting has started.
    const prefixChanges = input.settings.receiptPrefix !== undefined && input.settings.receiptPrefix !== current.receiptPrefix;
    const secrecyChanges = input.settings.ballotSecrecy !== undefined && input.settings.ballotSecrecy !== current.ballotSecrecy;
    const otpChanges = input.settings.otpMode !== undefined && input.settings.otpMode !== current.otpMode;
    if (otpChanges && input.settings.otpMode === 'SMS' && !providerFor('SMS')?.sendText) {
      throw new AppError('Phone verification needs SMS sending, which is not set up on this platform yet.', 409);
    }
    if (prefixChanges || secrecyChanges || otpChanges) {
      const tally = await prisma.electionTally.findUnique({ where: { electionId: election.id }, select: { ballotsCast: true } });
      if ((tally?.ballotsCast ?? 0) > 0) {
        throw new AppError(
          otpChanges
            ? 'Voting has already started, so phone verification can no longer be switched on or off.'
            : secrecyChanges
            ? 'Voting has already started, so secret or open ballot can no longer change: ballots already cast were stored under the current rule.'
            : 'Voting has already started, so the receipt prefix can no longer change: voters already hold receipts with the current one.',
          409
        );
      }
    }
    nextSettings = { ...current, ...input.settings };
  }

  const updated = await prisma.election.update({
    where: { id: election.id },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.year !== undefined ? { year: input.year } : {}),
      ...(input.description !== undefined ? { description: input.description || null } : {}),
      ...(input.startTime !== undefined ? { startTime: input.startTime } : {}),
      ...(input.endTime !== undefined ? { endTime: input.endTime } : {}),
      ...(nextSettings ? { settings: nextSettings } : {}),
    },
  });

  await writeAuditLog({
    action: 'ELECTION_UPDATED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    metadata: { changes: input },
    req,
  });

  return updated;
}

/** DRAFT -> ACTIVE. Refuses to open a ballot with nothing on it. */
export async function openElection(election: Election, actor: Actor, req?: import('express').Request) {
  await assertElectionNotLocked(election.id);

  if (election.status !== 'DRAFT' && election.status !== 'PAUSED') {
    throw new AppError(`Cannot open an election from ${election.status} status.`, 409);
  }

  const positionCount = await prisma.position.count({ where: { electionId: election.id } });
  if (positionCount === 0) {
    throw new AppError('Add at least one position before opening the election.', 409);
  }
  const candidateCount = await prisma.candidate.count({ where: { electionId: election.id } });
  if (candidateCount === 0) {
    throw new AppError('Add at least one candidate before opening the election.', 409);
  }

  const updated = await prisma.election.update({ where: { id: election.id }, data: { status: 'ACTIVE' } });

  await writeAuditLog({
    action: 'ELECTION_OPENED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    req,
  });

  return updated;
}

/** ACTIVE -> PAUSED. Voters see the "election paused" state; nothing already cast is affected. */
export async function pauseElection(election: Election, actor: Actor, req?: import('express').Request) {
  await assertElectionNotLocked(election.id);

  if (election.status !== 'ACTIVE') {
    throw new AppError('Only an active election can be paused.', 409);
  }

  const updated = await prisma.election.update({ where: { id: election.id }, data: { status: 'PAUSED' } });

  await writeAuditLog({
    action: 'ELECTION_PAUSED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    req,
  });

  return updated;
}

/** PAUSED -> ACTIVE. */
export async function resumeElection(election: Election, actor: Actor, req?: import('express').Request) {
  await assertElectionNotLocked(election.id);

  if (election.status !== 'PAUSED') {
    throw new AppError('Only a paused election can be resumed.', 409);
  }

  const updated = await prisma.election.update({ where: { id: election.id }, data: { status: 'ACTIVE' } });

  await writeAuditLog({
    action: 'ELECTION_RESUMED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    req,
  });

  return updated;
}

/** CLOSED -> ARCHIVED. Allowed even while locked — archiving only changes organizational status, never results. */
export async function archiveElection(election: Election, actor: Actor, req?: import('express').Request) {

  if (election.status !== 'CLOSED') {
    throw new AppError('Only a closed election can be archived.', 409);
  }

  const updated = await prisma.election.update({ where: { id: election.id }, data: { status: 'ARCHIVED' } });

  await writeAuditLog({
    action: 'ELECTION_ARCHIVED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    req,
  });

  return updated;
}

/**
 * Ends voting and automatically locks the election — the point at which results become final.
 * Locking the election row and certifying its final analytics snapshot happen in one transaction
 * (mirrors castVote's mutate-in-tx-then-log-after-commit pattern) so it's never possible to end up
 * with a CLOSED election and no certified snapshot from a mid-write failure.
 */
export async function closeElection(election: Election, actor: Actor, req?: import('express').Request) {
  if (election.status !== 'ACTIVE' && election.status !== 'PAUSED') {
    throw new AppError('Only an open or paused election can be closed.', 409);
  }

  const updated = await prisma.$transaction(
    async (tx) => {
      const result = await tx.election.update({
        where: { id: election.id },
        data: { status: 'CLOSED', isLocked: true, lockedAt: new Date(), lockedById: actor.id },
      });
      // Every secret ballot still in the box is counted before the result is certified.
      await countPendingBallots(tx, election, { flush: true });
      await certifyElectionResults(tx, election.id, actor.id);
      return result;
    },
    // Default 5s interactive-transaction timeout is too tight for certifyElectionResults' read
    // fan-out (positions/candidates/activity/audit log) over the network to Supabase's pooler.
    { maxWait: 20000, timeout: 15000 }
  );

  await writeAuditLog({
    action: 'ELECTION_CLOSED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    req,
  });
  await writeAuditLog({
    action: 'ELECTION_LOCKED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    metadata: { reason: 'election_closed' },
    req,
  });
  await writeAuditLog({
    action: 'ELECTION_RESULTS_CERTIFIED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    req,
  });

  return updated;
}

/** Manual/emergency lock — can be triggered at any time, independent of election status. */
export async function lockElection(election: Election, actor: Actor, reason: string, req?: import('express').Request) {
  if (election.isLocked) {
    throw new AppError('This election is already locked.', 409);
  }

  const updated = await prisma.election.update({
    where: { id: election.id },
    data: { isLocked: true, lockedAt: new Date(), lockedById: actor.id },
  });

  await writeAuditLog({
    action: 'ELECTION_LOCKED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    metadata: { reason },
    req,
  });

  return updated;
}

/** election.unlock permission only (enforced at the route level). A mandatory reason is required for the audit trail. */
export async function unlockElection(election: Election, actor: Actor, reason: string, req?: import('express').Request) {
  if (!election.isLocked) {
    throw new AppError('This election is not locked.', 409);
  }

  const updated = await prisma.election.update({
    where: { id: election.id },
    data: { isLocked: false, unlockedAt: new Date(), unlockedById: actor.id },
  });

  await writeAuditLog({
    action: 'ELECTION_UNLOCKED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: election.id,
    electionId: election.id,
    metadata: { reason },
    req,
  });

  return updated;
}

/**
 * Starts a new DRAFT election from an existing one in the SAME organisation: description, settings,
 * positions and candidates (photos copied when storage is configured), and optionally the electoral roll
 * as fresh voters. Never copies voting links, votes, tally counts, audit history or certification.
 */
export async function duplicateElection(source: Election, input: DuplicateElectionInput, actor: Actor, req?: import('express').Request) {
  const [positions, voters] = await Promise.all([
    prisma.position.findMany({ where: { electionId: source.id }, orderBy: { displayOrder: 'asc' }, include: { candidates: { orderBy: { displayOrder: 'asc' } } } }),
    input.includeVoters ? prisma.voter.findMany({ where: { electionId: source.id }, orderBy: { createdAt: 'asc' } }) : Promise.resolve([]),
  ]);
  const organizationId = source.organizationId;

  const { copy, candidatePairs } = await prisma.$transaction(
    async (tx) => {
      const copy = await tx.election.create({
        data: {
          organizationId,
          title: input.title,
          year: input.year ?? source.year,
          description: source.description,
          status: 'DRAFT',
          settings: readElectionSettings(source.settings),
        },
      });
      const candidatePairs: { from: string; to: string; photoUrl: string | null }[] = [];
      for (const p of positions) {
        const pos = await tx.position.create({
          data: { electionId: copy.id, organizationId, title: p.title, description: p.description, maxSelections: p.maxSelections, displayOrder: p.displayOrder },
        });
        await tx.positionTally.create({ data: { electionId: copy.id, positionId: pos.id } });
        for (const c of p.candidates) {
          const cand = await tx.candidate.create({
            data: { electionId: copy.id, organizationId, positionId: pos.id, name: c.name, bio: c.bio, displayOrder: c.displayOrder },
          });
          await tx.candidateTally.create({ data: { electionId: copy.id, candidateId: cand.id, positionId: pos.id } });
          candidatePairs.push({ from: c.id, to: cand.id, photoUrl: c.photoUrl });
        }
      }
      if (voters.length > 0) {
        await tx.voter.createMany({
          data: voters.map((v) => ({
            electionId: copy.id,
            organizationId,
            membershipNumber: v.membershipNumber,
            fullName: v.fullName,
            email: v.email,
            phone: v.phone,
            phoneKey: v.phoneKey ?? voterPhoneKey(v.phone),
            ward: v.ward,
            isActive: v.isActive,
          })),
        });
      }
      return { copy, candidatePairs };
    },
    { maxWait: 20000, timeout: 30000 }
  );

  // Photos are stored per candidate id, so each copied candidate gets its own file (best effort, outside
  // the transaction). Without storage configured the copied candidates simply have no photo yet.
  let photosCopied = 0;
  if (storageConfigured()) {
    for (const pair of candidatePairs) {
      if (!pair.photoUrl) continue;
      const url = await copyCandidatePhoto(pair.from, pair.to, pair.photoUrl).catch(() => null);
      if (url) {
        await prisma.candidate.update({ where: { id: pair.to }, data: { photoUrl: url } });
        photosCopied++;
      }
    }
  }

  await writeAuditLog({
    action: 'ELECTION_DUPLICATED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'ELECTION',
    targetId: copy.id,
    electionId: copy.id,
    metadata: { sourceElectionId: source.id, positions: positions.length, candidates: candidatePairs.length, voters: voters.length, photosCopied },
    req,
  });
  return copy;
}
