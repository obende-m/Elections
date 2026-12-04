/** Organisation logos: upload rules, where the logo appears, and PDF embedding. Synthetic data; storage is in memory. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import PDFDocument from 'pdfkit';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeElection, makeVoter, type Api } from './helpers';
import { setStorageForTests } from '../src/lib/storage';
import { drawResults, type ResultsDocumentData } from '../src/modules/reports/results.pdf';
import * as voterService from '../src/modules/voters/voter.service';

let server: Server;
let base: string;
let api: Api;
const stored = new Map<string, Buffer>();

// A real 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');

before(async () => {
  const s = await startServer();
  server = s.server;
  base = s.base;
  api = apiFor(s.base);
  setStorageForTests({
    async put(path, data) {
      stored.set(path, data);
      return `https://storage.example.test/${path}`;
    },
    async remove(paths) {
      for (const p of paths) stored.delete(p);
    },
  });
});

after(async () => {
  setStorageForTests(null);
  server.close();
  await prisma.$disconnect();
});

function upload(orgId: string, token: string, file: Buffer, name = 'logo.png', type = 'image/png') {
  const form = new FormData();
  form.append('logo', new Blob([file], { type }), name);
  return fetch(`${base}/api/orgs/${orgId}/logo`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
}

test('an owner uploads a logo; it shows in the profile, the sign-in profile and the voter screens', async () => {
  const org = await makeOrg({ name: 'Logo Org' });
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const res = await upload(org.id, owner.token, PNG);
  assert.equal(res.status, 200);
  const { organization } = (await res.json()) as { organization: { logoUrl: string } };
  assert.match(organization.logoUrl, new RegExp(`^https://storage\\.example\\.test/orgs/${org.id}/logo\\.png\\?v=\\d+$`));
  assert.ok(stored.has(`orgs/${org.id}/logo.png`));
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'ORGANIZATION_LOGO_UPDATED', organizationId: org.id } }));

  const me = (await (await api('/auth/me', { token: owner.token })).json()) as { user: { organizations: { logoUrl: string }[] } };
  assert.equal(me.user.organizations[0].logoUrl, organization.logoUrl, 'the workspace chrome gets it');

  const { election } = await makeElection(org.id, { status: 'ACTIVE' });
  const voter = await makeVoter(election);
  const { votingLink } = await voterService.issueToken(election.id, voter.id, { id: owner.user.id, fullName: 'Owner', role: 'ORG_OWNER' });
  const resolved = (await (await api(`/voters/token/${votingLink.split('/vote/')[1]}/resolve`)).json()) as { organization: { logoUrl: string } };
  assert.equal(resolved.organization.logoUrl, organization.logoUrl, 'voter screens get it');

  const del = await api(`/orgs/${org.id}/logo`, { method: 'DELETE', token: owner.token });
  assert.equal(del.status, 200);
  assert.equal(((await del.json()) as { organization: { logoUrl: string | null } }).organization.logoUrl, null);
  assert.ok(!stored.has(`orgs/${org.id}/logo.png`));
});

test('only real JPG/PNG/WEBP images up to 2 MB, whatever the browser claims', async () => {
  const org = await makeOrg();
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
  assert.equal((await upload(org.id, owner.token, svg, 'logo.png', 'image/png')).status, 400, 'an SVG renamed .png is refused');
  assert.equal((await upload(org.id, owner.token, Buffer.from('hello'), 'logo.jpg', 'image/jpeg')).status, 400);
  assert.equal((await upload(org.id, owner.token, PNG, 'logo.svg', 'image/svg+xml')).status, 400, 'SVG content type is refused');
  const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]);
  assert.equal((await upload(org.id, owner.token, big)).status, 400);
  assert.equal(stored.size === 0 || ![...stored.keys()].some((k) => k.includes(org.id)), true, 'nothing was stored');
});

test('logo changes are limited to organisation settings managers of that organisation', async () => {
  const a = await makeOrg();
  const b = await makeOrg();
  const officer = await makeMember(a.id, 'ELECTION_OFFICER');
  const ownerB = await makeMember(b.id, 'ORG_OWNER');
  const admin = await makeMember(a.id, 'ORG_ADMIN');
  assert.equal((await upload(a.id, officer.token, PNG)).status, 403);
  assert.equal((await upload(a.id, ownerB.token, PNG)).status, 404, 'another organisation cannot change it');
  assert.equal((await upload(a.id, admin.token, PNG)).status, 200, 'organisation admins can');
});

test('without storage configured, uploads are refused clearly (503)', async () => {
  setStorageForTests(null);
  try {
    const org = await makeOrg();
    const owner = await makeMember(org.id, 'ORG_OWNER');
    const prev = process.env.SUPABASE_URL;
    delete process.env.SUPABASE_URL;
    try {
      assert.equal((await upload(org.id, owner.token, PNG)).status, 503);
    } finally {
      if (prev) process.env.SUPABASE_URL = prev;
    }
  } finally {
    setStorageForTests({ async put(path, data) { stored.set(path, data); return `https://storage.example.test/${path}`; }, async remove(paths) { for (const p of paths) stored.delete(p); } });
  }
});

test('the results PDF embeds the organisation logo when there is one', async () => {
  const render = async (logo: Buffer | null) => {
    const data: ResultsDocumentData = {
      election: { id: 'e', title: 'Logo Election', year: 2026, status: 'CLOSED', startTime: null, endTime: null },
      registeredVoters: 1,
      ballotsCast: 1,
      abstainedVoters: 0,
      turnoutPct: 100,
      certifiedAt: null,
      organization: { name: 'Logo Org', timeZone: 'UTC', logo },
      positions: [],
    };
    const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<void>((r) => doc.on('end', () => r()));
    drawResults(doc, data, new Map(), 'Official Election Results');
    doc.end();
    await done;
    return Buffer.concat(chunks).toString('latin1');
  };
  assert.match(await render(PNG), /\/Subtype \/Image/);
  assert.doesNotMatch(await render(null), /\/Subtype \/Image/);
});
