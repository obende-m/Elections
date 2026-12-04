import { prisma } from '../../lib/prisma';
import type { ElectionAnalytics } from './analytics.service';

/**
 * The organisation's certified result records (Phase 10): one row per election whose results were frozen
 * at close. Totals only; each record's full results and documents stay behind the election's own routes.
 */
export async function listCertifiedResults(organizationId: string) {
  const snapshots = await prisma.electionResultSnapshot.findMany({
    where: { election: { organizationId } },
    orderBy: { certifiedAt: 'desc' },
    select: {
      certifiedAt: true,
      certifiedById: true,
      data: true,
      election: { select: { id: true, title: true, year: true, status: true } },
    },
  });
  const certifierIds = [...new Set(snapshots.map((s) => s.certifiedById).filter((id): id is string => Boolean(id)))];
  const certifiers = certifierIds.length
    ? await prisma.user.findMany({ where: { id: { in: certifierIds } }, select: { id: true, fullName: true } })
    : [];
  const nameOf = new Map(certifiers.map((u) => [u.id, u.fullName]));

  return snapshots.map((s) => {
    const data = s.data as unknown as ElectionAnalytics;
    return {
      electionId: s.election.id,
      title: s.election.title,
      year: s.election.year,
      status: s.election.status,
      certifiedAt: s.certifiedAt.toISOString(),
      // Null certifier: closed automatically at the scheduled end time.
      certifiedBy: s.certifiedById ? (nameOf.get(s.certifiedById) ?? 'Former member') : null,
      ballotSecrecy: data.ballotSecrecy ?? 'OPEN',
      registeredVoters: data.registeredVoters,
      ballotsCast: data.ballotsCast,
      turnoutPct: data.turnoutPct,
      positions: data.positions.length,
    };
  });
}
