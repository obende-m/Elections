# Platform Architecture — Election Management Platform

**Living document.** §1 describes what is **built now**. §2 describes the **target**, with the phase that delivers each part. Decisions referenced as D-nnn are in `DECISIONS.md`.

_Last updated: 2026-11-23 (after Phases 2.2 and 2.3)._

---

## 1. Current state (built)

### 1.1 Runtime topology
Unchanged from the IDA baseline (see `BASELINE_AUDIT.md` §3): React SPA on Vercel → Express API on Render → Supabase Postgres + Storage. The platform will get its **own** Supabase project and Render service. It never shares IDA's.

### 1.2 Data model and tenancy (Phase 2.1)

```
organizations ─┬─< elections (UNIQUE id+organizationId)
               │      ├─< positions      (electionId, organizationId) ─FK─▶ elections
               │      │     └─< candidates (positionId, electionId) ─FK─▶ positions
               │      │                    (electionId, organizationId) ─FK─▶ elections
               │      ├─< voters         (electionId, organizationId) ─FK─▶ elections
               │      │     ├─< voting_tokens (voterId, electionId) ─FK─▶ voters
               │      │     └─< message_logs  (voterId, electionId) ─FK─▶ voters
               │      ├─< votes  (electionId, organizationId) ─▶ elections
               │      │          (positionId, electionId)     ─▶ positions
               │      │          (candidateId, positionId)    ─▶ candidates
               │      │          (voterId, electionId)        ─▶ voters
               │      └─< tallies / activity_buckets / result_snapshot (keyed by election; analytics-internal)
               └─< audit_logs (organizationId; trigger copies it from the election when electionId is set)
users ─< sessions          (global identities; org memberships arrive in Phase 2.2)
```

- **organizationId** is stored on every table that holds people, ballots or messages. Composite foreign keys make inconsistent tenancy unrepresentable (D-003). The same composite keys enforce ballot integrity: a vote's candidate must stand for that vote's position, and its position, voter and token must belong to the same election.
- **Organisation deletion is RESTRICTed** wherever an organisation owns elections or audit rows. Organisations are suspended or archived, never cascaded away.
- **RLS** is enabled on every table.
  - Supabase Data API roles have no policies and see nothing (D-004a).
  - The `platform_app` role has per-table tenant policies (D-024). Organisation routes switch to it per transaction with `app.org_id` set, so Postgres limits them to their own organisation.
  - Cross-organisation paths (sign-in, voting links, console, worker) use the owner connection.
- **Legacy data** maps onto one generic organisation, `00000000-0000-4000-8000-000000000001` / `legacy-organization` (D-012). It is created only when elections exist.
- **Organisation profile fields**: slug, name, type, status (PENDING_APPROVAL / ACTIVE / SUSPENDED / REJECTED / ARCHIVED), description, logo, contacts, registration number, timezone, defaultCountryCode, settings JSON (branding, labels), approval and suspension metadata.

### 1.3 Application layer (Phases 2.2 and 2.3)

```
/api/auth/*                       login, refresh, logout, me (profile + memberships + permissions)
/api/orgs/:orgId/invitations      list / invite / resend / withdraw (member managers)
/api/public/invitations/*         preview, accept (secret in the body; D-026)
/api/orgs/:orgId/email-settings   get / update / test (owners and admins; credentials write-only; D-027)
/api/webhooks/resend[/org/:orgId] Resend delivery events (Svix-signed)
/api/voters/token/:token/resolve  public voter flow, unchanged (the token identifies election and org)
/api/voting/{ballot,cast}/:token
/api/platform/organizations       requirePlatformPermission: list (counts only), create (with owner), status
/api/platform/{activity,messaging} counts only (platform.organizations.view)
/api/platform/users[/:id/status]  every account; deactivate/reactivate (super admins; D-028)
/api/platform/settings            read (staff) / update (super admins)
/api/public/platform              support email, announcement, registration open
/api/orgs/:orgId/certified-results the organisation's certified result records (results.view)
/api/orgs                         my memberships
/api/orgs/:orgId                  resolveOrganization (own ACTIVE membership only, else 404)
   ├─ GET / PATCH                 profile; settings (org.settings.manage)
   ├─ /members                    list, add, role, suspend/reactivate, remove, reset-password
   ├─ /audit                      whole-organisation trail
   └─ /elections                  list (org.view), create (election.create)
       └─ /:electionId            resolveElection (WHERE organizationId = :orgId, else 404)
           ├─ GET/PATCH, /open /pause /resume /close /lock /unlock /archive
           └─ /voters /candidates /positions /results /reports /audit /voting/{records,receipts}
```

- `requireAuth` re-reads the user on every request. The JWT holds only `{sub, fullName}`.
- `requireActiveOrganization` freezes non-ACTIVE organisations.
- `requireOrgPermission(...)` checks the matrix in `src/lib/permissions.ts`.
- Services are unchanged in shape: they receive the already-verified election and filter every record by it. The `castVote` transaction is untouched apart from the `organizationId` column.
- **Client**:
  - `WorkspaceProvider` picks the organisation and election (remembered per browser) and sets the scoped API prefix.
  - On a switch it discards all cached data and remounts the pages.
  - Navigation and actions are hidden by permission; the server re-checks.
  - Voter screens are unchanged.

---

## 2. Target architecture

### 2.1 Layers
```
┌────────────── client (React SPA) ───────────────┐
│ /platform/*   platform admin shell   (Phase 12b)│
│ /o/:slug/*    organisation workspace (D-029)    │
│ /vote/:token  voter flow + OTP step  (Phase 12c)│
└──────────────────────┬──────────────────────────┘
                       │  Bearer access token (identity only)
┌──────────────────────▼──────────────────────────────────────────────┐
│ Express API                                                          │
│  requireAuth ─▶ loads user + memberships (DB-authoritative, per req) │
│  /api/platform/*        requirePlatformRole(...)                     │
│  /api/orgs/:orgId/*     resolveOrg ─▶ requireMembership ─▶           │
│                         requireOrgPermission('…')                    │
│  …/elections/:electionId/*  resolveElection(where org = :orgId)      │
│  /api/voting/*          token (+ OTP grant) — no admin session       │
│  /api/webhooks/:provider  signature-verified status callbacks        │
│  services (existing modules, now receiving an explicit scope)        │
│  distribution worker (in-process, FOR UPDATE SKIP LOCKED)            │
└──────────────────────┬──────────────────────────────────────────────┘
                       │ Prisma (org routes: platform_app + app.org_id per transaction; others: owner)
┌──────────────────────▼───────────────┐   ┌──────────────────────────┐
│ Postgres: composite FKs, RLS, trigger │   │ Messaging adapters (D-009)│
│ Storage: orgs/{orgId}/...             │   │ SMS · WhatsApp · Email    │
└───────────────────────────────────────┘   └──────────────────────────┘
```

### 2.2 Identity and authorisation (Phase 2.2, D-006)
- `User` is global (one login per person) with nullable `platformRole`.
- `OrganizationMembership(userId, organizationId, role, status)`.
- Permission matrix (initial):

| Permission | Owner | Org Admin | Cttee Chair | Cttee Member | Officer | Auditor |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| org.settings.manage, org.members.manage | ✓ | ✓ | | | | |
| committee.manage (assign committee roles) | ✓ | ✓ | ✓ | | | |
| election.create / edit draft | ✓ | ✓ | ✓ | ✓ | | |
| election.lifecycle (open/pause/resume/close), election.lock | ✓ | | ✓ | ✓ | | |
| election.unlock, election.archive, tallies.reconcile | ✓ | | ✓ | | | |
| ballot.manage (positions, candidates) | ✓ | ✓ | ✓ | ✓ | ✓ | |
| voters.manage / import | ✓ | ✓ | ✓ | ✓ | ✓ | |
| voters.view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| distribution.send | ✓ | ✓ | ✓ | ✓ | ✓ | |
| distribution.view, results.view, analytics.view, reports.export, audit.view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| votes.records.view, receipts.verify (open-ballot elections only) | ✓ | | ✓ | ✓ | | |

- Platform roles: platform admins manage organisations, users, settings and health. They have **no** organisation permissions (D-006).

### 2.3 Elections (Phase 6)
Multiple elections per organisation. Typed `ElectionSettings` stored in `Election.settings`: ballot secrecy (D-011), OTP mode (D-010), distribution channels, voter instructions, receipt prefix, voter custom fields (replacing "ward"). The baseline lifecycle, lock, ballot freeze, certification and `castVote` transaction are reused.

### 2.4 Voter distribution (built, D-007/D-008/D-009/D-023)
`DistributionCampaign` → `DistributionRecipient` → `MessageLog` (per channel). An in-process worker claims recipients with `SKIP LOCKED`, rotates the credential under the voter row lock (hash-only), and hands the link to `providerFor(channel)` (Twilio SMS, Twilio WhatsApp, Resend email, or the dev log adapter). An undelivered link is voided at once. `POST /api/webhooks/twilio/status` (signature-verified) records delivery. Admins see masked contacts, per-channel status, retry and stop; never a link.

### 2.5 Voter OTP (built, D-010)
`OtpChallenge` (one per link: HMAC'd code, expiry, attempts, send budget). `POST /api/voting/otp/:token/send` texts a code to the registered phone; `/verify` returns a 30-minute grant (separate key, bound to link and election) sent as `X-Ballot-Access`. `ballot` and `cast` require it when `otpMode = SMS`.

### 2.6 Ballot secrecy (built, D-011/D-022)
Per election, SECRET (default for new elections) or OPEN.

SECRET: cast = consume token + sealed ballot into `pending_ballots` (voter's transaction); count = separate transaction, batches of ≥5 shuffled into anonymous votes (`voterId NULL`, one batch time); close counts the rest before certification. A DB trigger refuses identified votes in secret elections; Vote Records is disabled; receipts confirm without a voter.

### 2.7 Storage
Organisation logos are stored at `orgs/{orgId}/logo.{ext}` (built; type detected from the bytes, ≤ 2 MB, old file removed, versioned URL). Candidate photo paths will move to `orgs/{orgId}/candidates/{candidateId}.{ext}`. Candidate photos and logos remain public-read, since they are published material. Nothing private goes into public buckets.

### 2.8 Deployment (unchanged pattern, separate resources)
A new Supabase project, a new Render service (`election-platform-server`) and a new Vercel project. Environment variables follow `server/.env.example`, plus messaging provider credentials in Phase 7. No production cut-over without explicit owner approval (roadmap Phase 13).
