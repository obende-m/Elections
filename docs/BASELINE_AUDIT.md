# Baseline Audit — IDA Electronic Voting System

| | |
|---|---|
| Audit date | 2026-11-22 |
| Source repository | `github.com/obende-m/IDA_ELECTIONS` (local checkout `Desktop/IDA`) |
| Baseline commit | `33dee64` — *feat: add shareable "I have voted" card after ballot confirmation* (`main`, in sync with `origin/main`) |
| Platform copy | `Desktop/voting/Election-Platform` (cloned from the local checkout, **no git remote**) |
| Audited by reading | every server module, lib, middleware, Prisma schema + 7 migrations, tests, CI, deployment config, client router/API layer/permission helpers |

This document records the system **as it was** before any platform work. It is not updated as the platform changes; see `ARCHITECTURE.md` for the current state.

---

## 1. State of the original repository (Phase 0)

| Check | Result |
|---|---|
| Working tree | Clean, nothing uncommitted |
| Branch | `main`, 0 ahead / 0 behind `origin/main` |
| Unmerged branches | None: every local and remote branch is already merged into `main` |
| Stash | 1 entry (`fix/twilio-invisible-chars`, "strip invisible chars + NAME= prefixes"). Left untouched. |
| Ignored local files | `server/.env` (real secrets; **not read, not copied**), `client/dist/`, `server/dist/` |
| Fingerprint | HEAD, status, stash, branches and the index hash were recorded before cloning and compared again afterwards: **identical** |

The platform copy was made with `git clone --no-hardlinks` from the local checkout, after which `origin` was removed. The platform repo therefore cannot push to `IDA_ELECTIONS`. It contains no `.env`.

## 2. Verified baseline health

All of these were run on the untouched clone before any change:

| Check | Result |
|---|---|
| `server: npx tsc --noEmit` | ✅ passes |
| `client: npm run build` (tsc + vite) | ✅ passes |
| `prisma migrate deploy` on an empty Postgres | ✅ all 7 migrations apply |
| Schema/migration drift check (CI's `migrate diff --exit-code`) | ✅ no drift |
| `server: npm test` (node:test, real Postgres `*_test` DB) | ✅ **76 / 76 pass**, 0 skipped |

The tests need a real PostgreSQL database whose name ends in `_test`; the test files refuse to run otherwise. This machine has no Postgres or Docker, so a throwaway `embedded-postgres` instance was run from the session scratch directory, bound to `127.0.0.1:54329`. It was not added to the project.

## 3. Architecture

```
Browser (voter phone / admin)           Render (Node 22, Express 4)              Supabase
┌───────────────────────────┐  HTTPS   ┌──────────────────────────────┐  Prisma  ┌──────────────┐
│ React 19 SPA (Vite, TS)   │ ───────▶ │ /api/*  helmet, CORS, JSON   │ ───────▶ │ Postgres     │
│ Tailwind v4, React Query  │  Bearer  │ modules/<feature>/           │          │ (pooled +    │
│ Vercel static hosting     │  + httpOnly refresh cookie               │          │  direct URL) │
└───────────────────────────┘          │ lib/ (tokens, crypto, audit) │ ───────▶ │ Storage:     │
                                       │ Twilio (SMS / WhatsApp)      │ service  │ candidate-   │
                                       └──────────────────────────────┘  role    │ photos (pub) │
                                                                                 └──────────────┘
```

- **Monorepo**: `client/` (Vercel, root dir `client`), `server/` (Render Blueprint `server/render.yaml`), `design/` (static Stitch HTML mockups + `DESIGN.md` "Sovereign Trust" design notes).
- **Server**: Express 4, TypeScript, Zod validation, Prisma 5 (PostgreSQL), argon2 passwords, JWT access tokens (15 min) and rotating opaque refresh tokens (7 days, sha256-hashed in `sessions`), helmet, `express-rate-limit` (in-memory), multer uploads, pdfkit + exceljs reports, `@supabase/supabase-js` used **only for Storage**, and the Twilio SDK.
- **Module pattern**: `routes → controller → service`. Each controller resolves the election with `getCurrentElection()` and passes `election.id` to the service. Services do the work and call `writeAuditLog`.
- **Client**: React 19, react-router 6 (lazy routes, a separate voter chunk), TanStack Query, react-hook-form + zod, lucide icons, Tailwind v4 design tokens in `index.css` ("Civic Editorial": paper / ink / civic teal / IDA brass).
- **Supabase usage**: Postgres (via Prisma, connecting as the DB owner) and one public-read Storage bucket. **Supabase Auth, Realtime and RLS are not used.** The client never receives a Supabase key.

## 4. Database models (Prisma, 15 models)

| Model | Purpose | Scope key | Notes |
|---|---|---|---|
| `User` | Admin accounts | global | `role` enum `SUPER_ADMIN / ELECTION_COMMITTEE / ADMIN / VOTER` (VOTER is never used for logins). The password-reset token is stored hashed. |
| `Session` | Refresh tokens | user | `token` = sha256 of the opaque refresh token |
| `Election` | One election | **none (global)** | `status` DRAFT→ACTIVE⇄PAUSED→CLOSED→ARCHIVED; separate `isLocked` guard; `settings Json?` (**unused**) |
| `Position` | Ballot contest | election | `maxSelections`, `displayOrder` |
| `Candidate` | Candidate | position (+ `electionId` column) | `electionId` has **no foreign key**. `photoUrl` points to the public bucket. |
| `Voter` | Electoral roll entry | election | unique `(electionId, membershipNumber)`; `ward`; denormalised `votingStatus` |
| `VotingToken` | Voting link credential | election + voter | `tokenHash` (sha256, unique) **and `tokenEncrypted` (AES-256-GCM, reversible)**; ISSUED/CONSUMED/REVOKED; immutable replacement chain `replacesTokenId` |
| `MessageLog` | One row per SMS/WhatsApp send | election + voter | Never stores the message text; `channel` WHATSAPP / SMS / MY_SMS |
| `Vote` | One row per selected candidate | election | **`voterId` stored on every vote (open ballot)**; `referenceNumber` receipt shared by all rows of one ballot; unique `(voterId, positionId, candidateId)` |
| `AuditLog` | Security trail | election (nullable) | Admin and voter actions, IP, user agent, JSON metadata |
| `CandidateTally`, `PositionTally`, `ElectionTally`, `ActivityBucket` | Incremental analytics counters | election | Updated inside the cast-vote transaction; `reconcileTallies` repairs drift |
| `ElectionResultSnapshot` | Certified results | election (1:1) | Written once on close; closed elections read this, never recompute |

**There is no Organization concept anywhere.** `Election` is the root of every tree and is itself global.

Integrity gaps found in the schema:
1. `Candidate.electionId` is a plain column with no relation, so the DB does not guarantee it matches `position.electionId`.
2. `Vote` has no DB-level guarantee that `candidateId` belongs to `positionId`, or that both belong to `electionId`. The application validates this in `castVote`.
3. `VotingToken.electionId` and `Voter.electionId` are not cross-checked by the DB.

## 5. Authentication and authorisation

- **Admin login**: email + password → argon2 verify with timing equalisation for unknown users → JWT `{sub, role, fullName}` (15 min) plus a rotating refresh cookie `ida_refresh_token` (httpOnly, `path=/api/auth`, SameSite configurable, Secure when needed).
- `requireAuth` **re-reads the user from the DB on every request**, so deactivations and role changes apply immediately. This is good and must be preserved.
- **Roles** form one global hierarchy: `SUPER_ADMIN ⊃ ELECTION_COMMITTEE ⊃ ADMIN` (`requireRole`).
  - ADMIN: voters, candidates, positions, results view, reports, audit log, sending links.
  - ELECTION_COMMITTEE: also election lifecycle (open/pause/resume/close/lock/edit), individual vote records, receipt verification.
  - SUPER_ADMIN: also unlock, archive, tally reconcile, user management.
- **CSRF**: `requireTrustedOrigin` checks `Origin` on the cookie-based `/refresh` and `/logout` routes.
- **Voters do not authenticate.** A voter is whoever holds the voting link (`/vote/:token`). There is no OTP and no second factor.
- **Password reset**: the token is generated and stored hashed, but **no email is sent**. The raw token is returned in non-production responses only. A Super Admin resets other admins manually.

## 6. Election lifecycle (as implemented)

- Exactly one "current" election, from `lib/election.ts#getCurrentElection()`: the most recent non-archived election, **auto-created if none exists**. Every admin endpoint operates on it implicitly (`/api/elections/current/...`). The comment in `election.routes.ts` confirms that multi-election create/list/switch was never built; those routes return 501.
- Transitions: open (needs ≥1 position and ≥1 candidate), pause, resume, close (atomically locks and certifies the snapshot in one transaction), archive (Super Admin, only from CLOSED), lock (emergency, committee), unlock (Super Admin, reason required).
- **Scheduled open/close is opportunistic**: `applyScheduledTransition` runs on each admin or voter request, using compare-and-swap updates. There is no cron, so with zero traffic a transition happens on the next request.
- **Ballot freeze**: once `ballotsCast > 0`, positions, candidates and seat counts cannot change. Deleting a position or candidate that has votes is blocked regardless.
- The lock (HTTP 423) guards every mutation of voters, tokens, candidates, positions and election config.

## 7. Voting flow and integrity (as implemented)

1. Admin issues a token: random 32 bytes as base64url (43 chars), with sha256 hash and AES-GCM ciphertext stored. The response contains the **raw voting link**.
2. The link is delivered by one of: Twilio SMS, Twilio WhatsApp (sandbox text or approved template), the admin's own phone (`sms:` URL or WhatsApp click-to-chat built **in the browser** from the decrypted link), or a CSV export of every link.
3. Voter opens `/vote/:token` → `resolve` (records first access) → `ballot` → `cast`.
4. `castVote` validates the election (ACTIVE, not locked), the voter (active), and every selection (each position at most once, no duplicate candidates, ≤ maxSelections, candidate belongs to position). Then in one transaction it:
   - takes a `FOR SHARE` lock on the election row (so close/lock cannot interleave),
   - takes a `FOR UPDATE` lock on the voter row,
   - refuses if any CONSUMED token exists for the voter,
   - claims the token with a CAS update `ISSUED→CONSUMED`,
   - revokes the voter's other ISSUED tokens,
   - inserts `Vote` rows, sets `votingStatus=VOTED`, and increments tallies.
5. It returns a receipt reference `IDA-XXXX-XXXX-XXXX`. The voter can generate an "I have voted" share card client-side, which carries no reference and no choices.

These protections are strong and are preserved as-is (see `DECISIONS.md`).

**Ballot secrecy:** the system is an **open ballot by explicit design** (schema comment: "per election committee decision"). `Vote.voterId` links every selection to the voter. Visibility of individual records is limited to ELECTION_COMMITTEE+ on the Vote Records page, and every view is audit-logged. Reports and exports never contain voter↔choice pairs. Voter names are redacted from audit-log views outside Vote Records (`redactActorName`). In addition, `VOTE_CAST` audit rows contain the voter id, the voter name and the receipt reference, and `VotingToken.consumedAt` equals `Vote.castAt` exactly. So even with `voterId` removed, the timestamps would re-link voters to ballots. **This matters for the secret-ballot design.**

## 8. Analytics, results, reports

- `analytics.service.ts` is the single reader of the tally tables. It provides turnout, per-position and per-candidate results, winner and runner-up, abstentions, hourly activity, link accounting, and recent activity.
- Closed and archived elections read the frozen `ElectionResultSnapshot`.
- Reports: summary / positions / participation / audit × PDF / XLSX / CSV, plus a results PDF with candidate photos and a certification page. Every export is audit-logged. The privacy tests (`reports-and-privacy.test.ts`) verify that no voter↔choice data appears in them.

## 9. Messaging (Twilio)

- `lib/sms.ts` and `lib/whatsapp.ts` call Twilio directly, enabled per environment variable (`SMS_ENABLED`, `WHATSAPP_ENABLED`). There is no provider abstraction.
- The message body contains the voting link. `MessageLog` deliberately stores no body.
- **Bug: delivery status never updates.** Both senders register `statusCallback = {PUBLIC_SERVER_URL}/api/twilio/status`, but **no `/api/twilio/status` route exists**. Every `MessageLog.status` stays at Twilio's initial response (`queued` / `accepted`) and "delivered/failed" is never recorded.
- Sends are synchronous inside the admin's HTTP request, one voter at a time. There is no queue, no bulk campaign and no retry.

## 10. Uploads

- Candidate photos: multer (memory), image MIME allow-list, uploaded with the service-role key to a **public-read** bucket at the deterministic path `candidates/{candidateId}.{ext}`. In a multi-tenant platform, candidate photos for any organisation are publicly fetchable by URL. That is acceptable for published candidate photos, but it must be documented.
- Voter import: CSV/XLSX via exceljs and csv-parse, with a per-row validation report.

## 11. Deployment and operations

- Vercel (client) + Render free plan (server, `prisma migrate deploy && prisma db seed && npm start` on every boot) + Supabase.
- GitHub Actions: `ci.yml` (Postgres 16 service, tsc, migrate, drift check, tests, client build), `keep-awake.yml` (cron pings the **IDA production** URL every 5 minutes), `keep-alive.yml` (disabled duplicate, also hardcoded to IDA production).
- Seeding: `prisma/seed.ts` upserts one SUPER_ADMIN from `SEED_ADMIN_*`. `seed-demo.ts` creates a synthetic IDA election and refuses non-localhost databases.

## 12. Existing security controls (keep all of these)

helmet; strict CORS to `CLIENT_URL`; `Cache-Control: no-store` on `/api`; 100 kB JSON limit; argon2; DB-authoritative role checks per request; refresh rotation; Origin check for cookie routes; login, reset and voting-token rate limits; error handler that hides non-operational messages; **path redaction of long opaque segments in error logs** (tested); hashed refresh and reset tokens; voting-token lookup by hash; CAS + row-lock double-vote prevention; election lock; ballot freeze; audit log on every mutation and on every denied token access; redaction of voter names in audit views; no message bodies stored.

## 13. Gaps, bugs and technical debt

| # | Finding | Severity for platform |
|---|---|---|
| G1 | **No tenancy at all**: `Election` is global, `User` roles are global, and `getCurrentElection()` picks "the latest election in the whole database". | Blocking. This is the core of the transformation. |
| G2 | **Admins can retrieve raw voting links** in 5 ways: the issue/replace responses, `GET /voters/:id/token/link`, `GET /voters/export/links` (CSV of every link), `GET /voters/whatsapp-queue`, and the "send from my phone" flows that build the message in the browser. This is enabled by the reversible `tokenEncrypted`. | Blocking for Phase 7 |
| G3 | Twilio status webhook route missing (§9), so delivery status is never updated. | High (distribution status is a Phase 7 requirement) |
| G4 | Open ballot only; no secret-ballot mode. Timestamp correlation (`consumedAt == castAt`) and `VOTE_CAST` audit metadata would defeat a naive secret mode. | High for non-IDA organisations |
| G5 | Receipt verification looks up `referenceNumber` **across all elections**. That is harmless today, but would become a cross-tenant lookup. | High once multi-tenant |
| G6 | Supabase RLS is not enabled. If the Supabase Data API (PostgREST) is on for the `public` schema, anyone with the project's anon key could read the tables. The IDA client never ships the anon key, but it is designed to be public. **This also applies to the original IDA production project and should be checked there** (Supabase → Table editor shows "RLS disabled" warnings). | High (defence in depth) |
| G7 | Integrity gaps in the schema (§4): Candidate.electionId has no FK; no composite consistency between vote, candidate, position and election. | Medium |
| G8 | Hardcoded IDA identity in 26 files: brand, copy, "IDA Electoral Committee", the `IDA-` receipt prefix, the `IDA-000-000` placeholder, "Ward" field, Nigeria time zone (`Africa/Lagos`) and `+234` default, the refresh-cookie name, invite texts, PDF headers, the voted card. | Medium |
| G9 | Password-reset delivery not implemented. | Medium |
| G10 | In-memory rate limiters (per instance). Fine on one Render instance; not on several. | Low now |
| G11 | Scheduled transitions only fire on traffic (§6). | Low (documented trade-off) |
| G12 | `Election.settings` JSON column unused. | Info (a good place for election configuration) |
| G13 | `keep-awake.yml` pings IDA production. In a cloned repo this would hit IDA from the platform's GitHub Actions. | **Fixed in the platform copy on day 1** (see CHANGELOG) |
| G14 | Audit log list is filtered by `electionId`, so org-level events (logins, user management; `electionId = null`) are invisible in the UI. | Low |

## 14. Preserve / improve / replace

**Preserve as-is**: castVote transaction design; token lifecycle immutability and the replacement chain; election lock and ballot freeze; analytics engine and certified snapshots; report generators and privacy rules; audit logging; error and log redaction; auth session design; test style (real Postgres, HTTP-level); UI component library and design tokens.

**Improve**: scope every query by organisation and election; add DB-level consistency constraints; make branding, labels, locale, time zone, phone country and receipt prefix per-organisation; make the voter "ward" a generic custom field; abstract messaging providers; add the delivery-status webhook; add per-election ballot-secrecy and OTP settings.

**Replace**: `getCurrentElection()` and the `/current` routes → explicit `/orgs/:orgId/elections/:electionId/...`; the global `Role` hierarchy → platform roles plus org-scoped memberships with a permission matrix; reversible `tokenEncrypted` and every link-revealing endpoint → backend-only distribution campaigns; the browser-side "send from my phone" flow → removed for platform elections (it cannot exist without revealing the link).

## 15. Risks of moving to multi-tenancy

1. **Cross-tenant leakage through a missed `where` clause.** Mitigations: a tenant guard that resolves the election through the org on every route, composite FKs, RLS as a second layer, and dedicated cross-tenant tests for every resource.
2. **Breaking proven vote integrity while refactoring.** Mitigation: don't rewrite `castVote`. Keep its tests green at every step and add tests before changing it.
3. **Losing IDA history in migration.** Mitigation: additive migrations with backfill into a "legacy organisation"; run only against a *copy* of IDA data; never touch IDA production.
4. **Removing link visibility breaks IDA's current workflow** (sending from the admin's own phone). Mitigation: documented decision; the platform offers provider-backed channels instead. The original IDA system keeps its workflow.
5. **Secret-ballot design mistakes** (timestamp, audit or receipt correlation). Mitigation: a dedicated design in `DECISIONS.md` plus tests asserting that no join path exists.
6. **Messaging cost and compliance** (Nigerian DND, WhatsApp template approval). Mitigation: provider adapters, dev/no-op adapter, no paid commitments without approval.
7. **Supabase free-tier limits and Render cold starts** on a multi-org platform. Mitigation: flagged in the roadmap before any production cut-over.
