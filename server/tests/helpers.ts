/** Shared fixtures for HTTP/DB tests (synthetic data only, against a `*_test` database). */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { OrgRole, OrganizationStatus, PlatformRole } from '@prisma/client';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ??= 'test-secret';
process.env.TOKEN_ENCRYPTION_KEY ??= 'a'.repeat(64);
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.VOTING_LINK_BASE_URL ??= 'http://localhost:5173';

const dbName = (process.env.DATABASE_URL ?? '').split('?')[0].split('/').pop() ?? '';
if (!dbName.endsWith('_test')) throw new Error(`Refusing to run against database "${dbName}" - its name must end in "_test".`);

import app from '../src/app';
import { prisma } from '../src/lib/prisma';
import { hashPassword } from '../src/lib/password';
import { signAccessToken } from '../src/lib/jwt';
import { voterPhoneKey } from '../src/lib/phoneKey';

export { prisma };
export const PASSWORD = 'correct-horse-battery-staple';

let seq = 0;
export const uniq = (label: string) => `${label}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export async function startServer(): Promise<{ server: Server; base: string }> {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

export type Api = (path: string, opts?: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> }) => Promise<Response>;

export function apiFor(base: string): Api {
  return (path, opts = {}) =>
    fetch(`${base}/api${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.headers ?? {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
}

let passwordHash: Promise<string> | null = null;

export async function makeUser(opts: { email?: string; fullName?: string; platformRole?: PlatformRole } = {}) {
  passwordHash ??= hashPassword(PASSWORD);
  return prisma.user.create({
    data: {
      email: opts.email ?? `${uniq('user')}@example.test`,
      fullName: opts.fullName ?? 'Test Person',
      platformRole: opts.platformRole,
      passwordHash: await passwordHash,
    },
  });
}

/** An access token exactly as the server issues it (identity only; roles are read from the DB per request). */
export function tokenFor(user: { id: string; fullName: string }): string {
  return signAccessToken({ sub: user.id, fullName: user.fullName });
}

export async function makeOrg(opts: { status?: OrganizationStatus; name?: string } = {}) {
  const slug = uniq('org');
  return prisma.organization.create({ data: { slug, name: opts.name ?? `Org ${slug}`, status: opts.status ?? 'ACTIVE' } });
}

export async function addMember(organizationId: string, userId: string, role: OrgRole, status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') {
  return prisma.organizationMembership.create({ data: { organizationId, userId, role, status } });
}

/** A user with a membership, plus their token. */
export async function makeMember(organizationId: string, role: OrgRole, fullName = `Test ${role}`) {
  const user = await makeUser({ fullName });
  const membership = await addMember(organizationId, user.id, role);
  return { user, membership, token: tokenFor(user) };
}

/** An election with one position and two candidates (tallies created the same way the services do). */
export async function makeElection(organizationId: string, opts: { status?: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'CLOSED'; title?: string } = {}) {
  const election = await prisma.election.create({ data: { organizationId, title: opts.title ?? 'Test Election', year: 2026, status: opts.status ?? 'DRAFT' } });
  const position = await prisma.position.create({ data: { electionId: election.id, organizationId, title: 'Chair' } });
  await prisma.positionTally.create({ data: { electionId: election.id, positionId: position.id } });
  const candidates = [];
  for (const name of ['Alpha', 'Bravo']) {
    const c = await prisma.candidate.create({ data: { electionId: election.id, organizationId, positionId: position.id, name } });
    await prisma.candidateTally.create({ data: { electionId: election.id, candidateId: c.id, positionId: position.id } });
    candidates.push(c);
  }
  return { election, position, candidates };
}

let phoneSeq = 0;

/** A voter with their own phone number: two voters on one roll never share one (D-034). */
export async function makeVoter(election: { id: string; organizationId: string }, fullName = 'Test Voter') {
  const phone = `0801${String(2345678 + phoneSeq++).padStart(7, '0')}`;
  return prisma.voter.create({ data: { electionId: election.id, organizationId: election.organizationId, membershipNumber: uniq('M'), fullName, phone, phoneKey: voterPhoneKey(phone) } });
}

/** Path prefix for an election's admin API. */
export const E = (election: { id: string; organizationId: string }) => `/orgs/${election.organizationId}/elections/${election.id}`;
