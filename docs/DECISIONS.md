# Architecture Decision Record

Each decision lists the options considered, the choice, and the reasoning. Status values: **Accepted** (in force), **Proposed** (designed, not built yet), **Superseded**.

---

## D-001 Work in a separate clone; never touch the IDA repository — Accepted (2026-11-22)

- **Options**: (a) branch inside `IDA_ELECTIONS`; (b) fork on GitHub; (c) local clone with the remote removed, later pushed to a new repo.
- **Choice**: (c). `Desktop/voting/Election-Platform`, cloned from the local IDA checkout, with `origin` removed.
- **Why**: (a) risks accidental pushes or merges into the production repo. (b) GitHub forks keep a visible link and PRs default to the upstream. With (c), pushing to IDA is impossible until someone deliberately adds a remote. The `main` branch stays an exact mirror of IDA `33dee64`, and platform work happens on `platform/*` branches.

## D-002 Shared database, shared schema, `organizationId` on every org-owned row — Accepted

- **Options**: (a) database per tenant; (b) Postgres schema per tenant; (c) shared tables with a tenant column.
- **Choice**: (c).
- **Why**: Supabase free and Pro plans give one database. Prisma does not support dynamic schemas well. Migrations for (a) or (b) multiply per tenant. (c) is standard for SaaS at this scale and can be enforced at three layers: application guard, DB constraints, and RLS (D-004).

## D-003 Tenant consistency guaranteed by composite foreign keys — Accepted

- **Problem**: `organizationId` on a child row could disagree with its parent election's organisation, either through a bug or a malicious direct write.
- **Choice**: `elections` gets `UNIQUE (id, organizationId)`. Each election-owned table references `(electionId, organizationId) → elections(id, organizationId)`. Integrity gaps in the original are closed the same way:
  - Candidate → Position via `(positionId, electionId)`
  - Vote → Position via `(positionId, electionId)`
  - Vote → Candidate via `(candidateId, positionId)`
  - Vote, VotingToken, MessageLog → Voter via `(voterId, electionId)`
- **Why**: The database itself then refuses a voter in Org A attached to an election in Org B, a vote for a candidate from another position, and so on. These errors cannot occur silently.
- **Scope**: Analytics-internal tables (`candidate_tallies`, `position_tallies`, `election_tallies`, `activity_buckets`, `election_result_snapshots`) stay keyed by election or candidate only. They have exactly one reader (`analytics.service.ts`), which is always reached through a tenant-verified election, and they hold no personal data. RLS policies (D-004b) cover them through their election.

## D-004 Database security layer: RLS in two steps — Accepted (a) / Proposed (b)

- **(a) Accepted, built in Phase 2.1**: enable Row Level Security on **every** table with **no permissive policies**.
  - Supabase exposes the `public` schema through its Data API (PostgREST) to the `anon` and `authenticated` roles. With RLS on and no policies, those roles see nothing, even if someone obtains the anon key.
  - The application connects as the table owner, which bypasses non-forced RLS, so Prisma keeps working unchanged.
  - A test asserts that every table has RLS enabled, so future migrations cannot forget.
- **(b) Proposed for Phase 2.4**: per-tenant policies for the application itself. This needs a dedicated non-owner DB role (`platform_app`, no BYPASSRLS), policies of the form `organization_id = current_setting('app.org_id')::uuid`, and a Prisma client extension that runs each tenant request in a transaction with `SET LOCAL app.org_id`.
  - **Trade-offs**: an extra round trip per request; care with PgBouncer transaction pooling (it works with `SET LOCAL` inside a transaction); platform-level jobs need an explicit bypass role.
  - It is done after the app-layer guard exists, so there is a working baseline to compare against.
- **Not chosen**: using Supabase Auth JWTs plus PostgREST directly from the browser. That would require rewriting the whole backend and moving business rules (vote casting, locks) into SQL.

## D-005 Organisation-scoped URLs on the API — Accepted (built 2026-11-23, Phase 2.3)

- **Options**: (a) `X-Organization-Id` header; (b) subdomain per org; (c) path `/api/orgs/:orgId/...`.
- **Choice**: (c), with `/api/orgs/:orgId/elections/:electionId/<resource>` for election-owned resources. The frontend uses slugs (`/o/:orgSlug/...`) and resolves them to ids.
- **Why**: the path is explicit in logs and audit, can't be "forgotten" by a client the way a header can, and suits Vercel and Render default domains with no wildcard DNS (b requires a custom domain and wildcard certificates). A single middleware chain resolves the org and checks membership. A second resolves the election **with `organizationId` in the `where`**, so an election id from another org returns 404. This replaces `getCurrentElection()` and every `/current` route.

## D-006 Identity: global users, org-scoped memberships, separate platform roles — Accepted (built 2026-11-23, Phase 2.2)

- **Model**:
  - `User`: one login per person (email unique), plus nullable `platformRole ∈ {PLATFORM_SUPER_ADMIN, PLATFORM_ADMIN, PLATFORM_SUPPORT}`.
  - `OrganizationMembership(userId, organizationId, role, status)`, unique per (user, org).
- **Org roles**: `ORG_OWNER, ORG_ADMIN, COMMITTEE_CHAIR, COMMITTEE_MEMBER, ELECTION_OFFICER, AUDITOR`.
- **Permissions** are a code-level matrix (role → set of permission strings), checked by `requireOrgPermission('election.lifecycle')`. Using strings rather than role comparisons means roles can later become configurable per org without touching routes.
- **Platform roles grant no organisation data access.** The org guard looks only at memberships, never at `platformRole`. A platform admin who needs to see an org's data must be made a member, which is audit-logged and visible to the org. This makes it structurally impossible for platform staff to read ballots by default.
- **Voters are not users.** They access elections through their voting credential, plus OTP (D-010) where it is required. A "voter portal" login across elections is future work.
- **Legacy role mapping** (keeps IDA's behaviour exactly):

  | IDA role | Platform role |
  |---|---|
  | SUPER_ADMIN | ORG_OWNER |
  | ELECTION_COMMITTEE | COMMITTEE_MEMBER (with the same powers the IDA committee had: lifecycle, lock, vote records, receipts) |
  | ADMIN | ELECTION_OFFICER |

  COMMITTEE_CHAIR adds unlock, archive, reconcile and committee management. No legacy account becomes a platform admin automatically.

## D-007 Voting credentials are never recoverable: hash-only tokens, rotate on resend — Accepted (built 2026-11-26)

- **Options**:
  - (a) Keep the reversible `tokenEncrypted` but hide it behind the API.
  - (b) An encrypted, time-limited "delivery vault" readable only by the distribution worker, under a separate key.
  - (c) Store **only the hash**. The raw token exists only in memory between generation and hand-off to the provider. Any later resend or reminder **rotates** the credential (revoke + issue a new one in the existing replacement chain).
- **Choice**: (c).
- **Why**: (a) still lets anyone with DB plus key access, or a future careless endpoint, mint working links. (b) is defensible, but adds a second key and keeps a secret at rest. With (c) there is nothing to leak: no admin endpoint, export, log or DB dump can contain a usable link.
  - Multi-channel sends and fallback channels within a single dispatch reuse the in-memory token.
  - The cost is that a reminder invalidates the previous link. The message text says so ("this replaces any earlier link").
- **Consequences**:
  - The issue/replace responses, `GET /token/link`, `export/links`, `whatsapp-queue` and the browser-side "send from my phone" flow are removed from the platform.
  - `tokenEncrypted` becomes nullable and is cleared for migrated rows. Legacy links keep working because verification uses the hash.

## D-008 Distribution as a Postgres-backed job queue — Accepted (built 2026-11-26)

- **Options**: (a) send synchronously in the request (current); (b) Redis/BullMQ; (c) Postgres table plus an in-process worker using `FOR UPDATE SKIP LOCKED`.
- **Choice**: (c).
- **Why**: no new paid infrastructure (Render free and starter plans have no Redis); transactional with token creation; survives restarts; scales to thousands of voters per campaign.
- **Model**: `DistributionCampaign` → `DistributionRecipient` (unique per campaign and voter, giving idempotency) → per-channel attempts recorded by extending `MessageLog` with `campaignId` / `recipientId` / `provider`.
- The missing provider status webhook (baseline G3) is added here, with provider signature verification.

## D-009 Messaging through provider adapters — Accepted (built 2026-11-26: Twilio SMS, Twilio WhatsApp, Resend email, dev log; Termii and the Meta Cloud API still to add)

- **Interface**: `MessagingProvider { channel; send(to, template, vars) → {providerMessageId, status}; parseStatusWebhook(req) }`.
- **Adapters** (official APIs only, no WhatsApp Web automation):

  | Channel | Adapters |
  |---|---|
  | SMS | Twilio (existing code, refactored); Termii (Nigeria-focused, supports DND-compliant routes); optionally Africa's Talking |
  | WhatsApp | Meta WhatsApp Cloud API (direct, official); Twilio WhatsApp (existing) |
  | Email | Resend (free tier suits development); SMTP adapter as a provider-neutral fallback |
  | Dev | `log` adapter that records *masked* destinations and never the URL. Tests use an in-memory capture adapter. |

- Credentials stay in server environment variables, chosen per platform via configuration. Per-organisation sender identities (alphanumeric sender ID, WhatsApp number) are org settings that reference platform-managed credentials.
- Current pricing and Nigerian sender-ID registration rules must be confirmed with each provider before any paid commitment; that commitment needs the owner's approval.

## D-010 Voter OTP implemented in-house, not with Supabase Auth — Accepted (built 2026-11-27; limits: 5-minute code, 5 tries, 30 s resend cooldown, 5 sends/link/day, 30-minute grant)

- **Options**: (a) Supabase Auth phone OTP; (b) Twilio Verify; (c) our own OTP (HMAC-hashed 6-digit code, expiry, attempt and resend limits) sent through the D-009 SMS adapter.
- **Choice**: (c) by default, with (b) as an optional adapter.
- **Why**: (a) would create a Supabase `auth.users` identity per voter per phone and couple voter identity to Supabase Auth sessions, while we need OTP strictly as a step bound to *one voting token in one election*. It also needs its own SMS provider configuration inside Supabase, and gives less control over limits and audit.
- **Flow**:
  1. Verify the token, then send the OTP to the **registered** phone.
  2. Verify the code, which yields a short-lived signed "ballot access" grant bound to `tokenId`.
  3. `ballot` and `cast` require the voting token **and** the grant when the election requires OTP.
- The OTP never marks a token as used and never decides vote status.

## D-011 Ballot secrecy is a per-election setting — Accepted (built 2026-11-25; implementation in D-022, which supersedes the hour-granularity idea below)

- `Election.ballotSecrecy ∈ {SECRET, OPEN}`. New elections default to **SECRET**. Migrated IDA elections are **OPEN**, because that is what their committee decided and what their data already is.
- **SECRET** means:
  - `Vote.voterId` is null.
  - Vote timestamps are stored at hour granularity (the same as the activity buckets), so `token.consumedAt` cannot be joined to a ballot.
  - `VOTE_CAST` audit rows carry no receipt reference.
  - The Vote Records screen is disabled.
  - Receipt verification confirms that the ballot exists and its contest counts, never who cast it.
- Participation ("has voted") remains visible through the token and voter status, which is required for reminders and turnout.
- **Residual risk, documented in `TENANT_SECURITY.md`**: a database superuser with physical-storage or WAL access might correlate insert order. The threat model covers application users, exports and DB dumps, not the DB host.

## D-012 IDA migration via an additive migration plus a "legacy organisation" — Accepted (Phase 2.1)

- The tenancy migration adds nullable columns. If any elections exist, it creates **one** organisation with a fixed id `00000000-0000-4000-8000-000000000001`, slug `legacy-organization` and the generic name "Legacy Organization", then backfills every row and only then sets the columns NOT NULL.
- A separate, explicit script (`claim-legacy-organization`, Phase 13) renames it, for example to "Igarra Development Association", slug `ida`.
- **Why**: migrations must stay generic; no IDA name is hardcoded in schema history. The backfill must not depend on application code. Running the same migration on an empty database creates no organisation.
- **Process**: the migration is only ever applied to a **copy** of IDA's data (`pg_dump` → new Supabase project → `migrate deploy`), never to IDA production. Exact steps are in Phase 13 of the roadmap.

## D-013 Transitional single-organisation shim — Superseded (removed 2026-11-23 by D-005)

- Until org-scoped routes exist, `getCurrentElection()` keeps working by using the legacy organisation (find or create the fixed id). The existing UI and the 76 existing tests then keep passing while the data layer changes underneath.
- The shim is marked `TEMPORARY(platform-2.3)` in code and is deleted when `/current` routes are removed.

## D-014 Local test database — Accepted

- Tests require real Postgres, as in the original. CI keeps its Postgres 16 service container.
- On Windows machines without Postgres, any local Postgres works: an install, Docker, or a throwaway `embedded-postgres` run outside the repo. The database name must end in `_test`, as before.
- Nothing is added to the project's dependencies for this.

## D-015 Decouple from IDA infrastructure in the clone — Accepted (2026-11-22)

- `keep-awake.yml` no longer has a default URL or an active schedule. The duplicate `keep-alive.yml`, hardcoded to IDA production, is removed. The Render service is renamed `election-platform-server`, and the npm packages `election-platform-server` and `election-platform-client`.
- **Why**: a cloned workflow must not ping the IDA production server, and a Render Blueprint with the same service name must not collide with or adopt the IDA service.

## D-016 The bootstrap seed creates the first platform super admin, and only the first — Accepted (2026-11-23)

- **Problem**: the seed runs on every deploy. The original version upserted a super admin by `SEED_ADMIN_EMAIL`, so changing that environment variable silently created a new top-level administrator on the next deploy. This was found by testing during Phase 2.2.
- **Choice**: the seed acts only while **no** `PLATFORM_SUPER_ADMIN` exists. It creates one, or grants the role to an existing account with that email (for example on a migrated copy of the IDA data). After that it never changes anyone, whatever the environment says. Further platform staff are granted in the application (Phase 3).
- The password of an existing account is never touched. A platform super admin has no organisation access (D-006).

## D-017 Non-members get 404, not 403; members get 403 for missing permissions — Accepted (2026-11-23)

- Anything outside the caller's own active memberships returns **404**: another organisation, an election of another organisation (even under your own org prefix), or a record id from another election. A 403 would confirm that the resource exists.
- Inside your own organisation, a missing permission returns **403**, so the UI can explain it.
- **Suspended organisations**: members can still read the organisation profile (to see the status). Every other organisation route returns 403. Voting links refuse with 403, and the refusal is audited (`TOKEN_ACCESS_DENIED`, reason `ORGANIZATION_INACTIVE`). Nothing is deleted.
- Allowed status transitions: `PENDING_APPROVAL → ACTIVE | REJECTED`, `ACTIVE ⇄ SUSPENDED`, `ACTIVE | SUSPENDED | REJECTED → ARCHIVED`. A reason is required for suspend, reject and archive. Each change is written to the organisation's own audit trail.

## D-018 Accounts are shared across organisations, so no organisation may alter an account — Accepted (2026-11-23)

- **Adding a member** whose email already has an account links that account **unchanged**. The name and password in the request are ignored, and the email is matched case-insensitively so legacy mixed-case emails don't create duplicates.
- **Removing a member** deletes the membership only. The account, its other organisations and its audit history remain. (The baseline's "delete account" action does not exist at organisation level.)
- **Password reset by an organisation** is allowed only when the account belongs to **no other organisation** and holds **no platform role**. Otherwise an admin of a small organisation could take over an account that owns a different organisation.
- **Last owner**: an organisation always keeps one active owner. The check runs in a transaction that locks the owner rows, so two owners demoting each other at the same moment cannot both succeed (tested).
- **Who manages whom**: owners manage everyone; org admins manage everyone except owners; committee chairs manage committee members, officers and auditors only; nobody changes their own membership.

## D-019 Tenant RLS policies (2.4) are deferred, with the reason recorded — Superseded by D-024 (built 2026-11-28)

- **What 2.4 needs**: app connections as a non-owner role, plus `SET LOCAL app.org_id` inside the same transaction as every query.
- **The obstacle**: the services already run their own interactive Prisma transactions (cast vote, close and certify, token issue, member changes). Prisma does not support nesting interactive transactions, so a per-request wrapping transaction would mean rewriting each of those. That is a real risk to the vote-integrity code.
- **Options**:
  - (a) A Prisma client extension that sets the variable in a batch transaction around each single query, plus an explicit `set_config` at the start of every interactive transaction.
  - (b) Move to a driver adapter with per-connection session state.
  - (c) Rely on L1–L5 for now.
- **Choice**: (c) for the moment, then (a) as its own increment, with the vote-integrity suite as the guard.
- **Why this is acceptable**: L1 (composite FKs) makes wrong-tenant *writes* impossible at the DB. L3 blocks every non-owner DB client. L4 and L5 are covered by the cross-tenant HTTP suite. L6 adds protection against a future *read* bug in application code, so it stays on the roadmap before production.

## D-020 Public self-registration, safely — Accepted (2026-11-23)

- **Options**: (a) only platform-created organisations; (b) open registration that goes live at once; (c) open registration that waits for approval.
- **Choice**: (c), with (a) available by setting `PUBLIC_REGISTRATION_ENABLED=false`.
- **Rules**:
  - Every registration is `PENDING_APPROVAL`. The registrant becomes its owner and can sign in to see the status, but every organisation route except the profile, and all voting, stays closed until approval (D-017).
  - If the email already has an account, the registrant must give **that account's current password**. Otherwise anyone could make a stranger the "owner" of an organisation.
  - Registration never grants a platform role.
  - 5 attempts per hour per IP. The enabled check runs before the limiter.
- **Platform console scope** (same increment):
  - The console shows counts, profiles, owners' contacts and the platform's own history.
  - The platform audit trail contains platform-level events (organisation and election both null: sign-ins, platform role changes, unknown voting-link probes) and organisation lifecycle actions. It never contains organisation-internal events.
  - Health reports whether each dependency is configured, never its value.

## D-021 Election settings ship only with their enforcement — Accepted (2026-11-24)

- **Settings now**: `receiptPrefix`, `voterIdLabel`, `voterGroupLabel` (null hides the field), `voterInstructions`. They are stored in `elections.settings` and always read through `readElectionSettings()`, which drops unknown keys and replaces invalid values with defaults.
- **Not yet settings**: `ballotSecrecy` (Phase 9), `otpMode` (Phase 8), `channels` (Phase 7). Showing a "secret ballot" switch before votes are actually stored without voter identity would mislead organisations about the protection they get.
- **Receipt prefix**:
  - letters only, so receipt lookup can always parse a typed reference;
  - defaults to the initials of the organisation name (e.g. "Hillside Secondary School" → HSS);
  - frozen after the first ballot;
  - the migration gives legacy elections `IDA`, preserving their receipts.
- **Grouping field**: one configurable label over the existing `voters.ward` column, not arbitrary custom fields. This covers ward, class, department and parish without a new data model. Generic custom fields can come later if organisations need more than one.
- **Time zone**: one per organisation (`Organization.timezone`). Voter messages, SMS/WhatsApp texts, PDFs and admin screens all render in it. Documents receive it in their data, never through module state.

## D-022 Secret ballots through a sealed ballot box and batch counting — Accepted (2026-11-25)

- **Threat model**: someone who can read everything the platform stores (admins via any API, report and export readers, anyone with `SELECT` on the live database, or anyone holding a DB dump) must not be able to learn how a named voter voted.
- **Why simpler designs fail**: removing `voterId` is not enough.
  - Same-transaction writes give the token row and the vote rows the same `xmin`, so any SQL user can join them.
  - Exact or hourly timestamps link a ballot to a voter whenever few people vote in a window.
  - Tally `updatedAt` changes at the voter's exact moment.
  - The `VOTE_CAST` audit row held the receipt number.
- **Design**:
  1. **Cast**, in the voter's transaction: the token is consumed (atomic CAS + voter row lock, unchanged), the voter is marked VOTED, participation is counted (ballots cast, hourly activity), and the ballot `{receipt, selections}` goes into `pending_ballots`.
     - The ballot is sealed with AES-256-GCM. The key is derived by HKDF from `TOKEN_ENCRYPTION_KEY` and is never stored in the DB.
     - The row has no voter and no timestamp.
  2. **Count**, in a separate transaction: once ≥ `BALLOT_BATCH_MIN` (5) ballots wait, a batch is taken with `SKIP LOCKED`, decrypted, shuffled, and written as vote rows. The rows are also shuffled, have `voterId NULL` and share one batch time. Tallies are updated and the box rows deleted. All rows of the batch share the counting transaction's `xmin`.
  3. **Close** (manual or scheduled): inside the closing transaction, every remaining ballot is counted (waiting for any concurrent batch), then results are certified.
- **Database backstop**: a trigger refuses any vote with a voter in an election configured SECRET.
- **What admins see**:
  - turnout at once; candidate totals in batches (with a notice);
  - receipts become verifiable once counted, and show no voter, time or links;
  - Vote Records does not exist;
  - the "show this ballot's choices" button is not offered for secret receipts (it would enable vote buying or coercion).
- **Choice of mode**: per election, frozen after the first ballot. New elections are SECRET; stored elections without the key read as OPEN, which is what they were.
- **Residual risks** (documented, not hidden):
  1. **Anonymity set = batch.** Someone watching the live database during voting knows a batch contains these ≥5 voters, but not which ballot is whose. The final flush at close may be smaller than 5; it is still unlinkable via `xmin`, but a watcher who saw exactly which tokens were consumed since the last batch knows that small group.
  2. **Key + live access before counting**: someone holding both the server secret and live DB access, between cast and count, could decrypt a pending row and use its insertion order. That combination is the same trust as running the server itself.
  3. **Key rotation**: rotating `TOKEN_ENCRYPTION_KEY` while ballots are pending would make them unreadable. Never rotate it during an open secret election (close counts everything first).
  4. **Receipt holders**: whoever holds a receipt number can see that ballot's choices in the votes table with DB access, as with any receipt-based scheme. The application never shows them.
  5. **Database host forensics** (WAL, physical pages, dead tuples before vacuum) are outside the application threat model.

## D-023 Distribution rules that follow from hash-only links — Accepted (2026-11-26)

- **Mint at send time, revoke first.** A voter may hold only one live link (unique index), so the worker revokes outstanding links and mints the new one in the same locked transaction, then sends.
  - If no channel accepts the message, the new link is revoked immediately, and the voter is shown as "Failed" with the reason and a retry button.
  - **Consequence**: a failed resend leaves that voter without a working link until a retry succeeds. That is the price of never storing a recoverable link, and the admin sees it at once.
- **One link per voter per send, on every chosen channel.** SMS and email to the same voter carry the same link, held in memory only.
- **No overlapping sends.** A voter waiting in one active send is skipped by another ("Already queued in another send"), so two sends cannot invalidate each other's links.
- **Re-check at send time.** A voter who voted, was deactivated, or whose election closed or locked after the send was queued is skipped, not sent.
- **Existing reversible copies** (legacy IDA rows) are not erased by migration. An explicit, audited script does it, by decision of the owner (it is irreversible). The platform never reads the column either way.

## D-024 Tenant RLS policies through a per-transaction role switch — Accepted (2026-11-28; supersedes the deferral in D-019)

- **Mechanism** (D-019 option a, built):
  - A NOLOGIN, NOBYPASSRLS role `platform_app` has table grants and per-table policies. The app keeps one connection user.
  - Inside organisation routes, every query runs in a transaction that first executes `set_config('role','platform_app',true)` and `set_config('app.org_id',<org>,true)`. Both are transaction-local, so nothing survives on a pooled connection; this is safe with Supabase's transaction pooler.
  - The scope is an `AsyncLocalStorage` entered by `resolveOrganization`, only after the caller's active membership is verified (`src/lib/tenantContext.ts`).
  - A Prisma query extension wraps single queries as `[scope, query]` batches. An interactive transaction scopes itself once at its start, and its queries are not re-wrapped. A batch transaction gets the scope prepended (`src/lib/prisma.ts`). No service code changed for this.
- **Why not one wrapping transaction per request**: the vote-integrity code runs its own interactive transactions, and Prisma cannot nest them (D-019).
- **Why a role switch instead of FORCE RLS on the owner**:
  - Superusers, and on Supabase roles with BYPASSRLS, ignore RLS even when forced.
  - A separate role also fails closed: with the role active and no organisation set, every policy compares with NULL and returns nothing.
- **Scope boundary**: sign-in, the voter link flow, webhooks, the platform console and the distribution worker are cross-organisation by nature and keep the owner connection; their isolation stays with L4/L5. The worker explicitly leaves any scope (`runOutsideTenant`).
- **Policy shapes**:
  - organisation-owned tables: `organizationId = app_current_org()`;
  - tally, bucket and snapshot tables: through their election;
  - `organizations`: read and update only itself;
  - `users`: read all (adding a member links an existing account by email), insert allowed, update only accounts *managed by* this organisation;
  - `sessions`: see and end only those accounts' sessions;
  - `_prisma_migrations`: no access.
- **A security check RLS would have broken, now in the DB**:
  - The guard against cross-organisation account takeover counts the target's memberships in *other* organisations. Under RLS that count saw 0, so the reset was allowed (caught by `access-control`).
  - It is now the `SECURITY DEFINER` function `account_managed_by_org(user, org)`, which answers only that yes/no question.
  - Both the app check and the `users`/`sessions` policies use it, so the database refuses the takeover even without the app check.
- **Cost**: each scoped single query costs one extra statement in a short transaction. This is acceptable at election-admin volumes; it can be revisited with a driver adapter (D-019 option b) if profiling shows it matters.
- **Deployment requirement**: the runtime database user must be able to switch to `platform_app`. The migration grants it to the user that runs migrations; if the app connects as a different user, run `GRANT platform_app TO <that user>`. `/api/health/ready` returns `503 TENANT_ROLE_UNAVAILABLE` until this is right.

## D-025 Dependency advisories at the Phase 16 audit — Accepted (2026-11-28)

`npm audit --omit=dev`:
- **Fixed** with semver-compatible updates (lockfile only): `qs` (server; DoS).
- **zod < 4.6.6 (high: memory exhaustion validating oversized constrained collections)**, server and client.
  - Exposure: low. JSON bodies are capped at 100 KB, and uploads are size-limited before any validation runs. On the client it can only affect the user's own tab.
  - The fix is zod 4, a breaking API change across every schema.
  - **Decision**: migrate to zod 4 as its own increment before production, with the full suite as the guard. Not done silently inside the security pass.
  - **Done 2026-11-28**:
    - zod 4.6.7 on server and client; `@hookform/resolvers` 5.9.2 on the client (3.x does not support zod 4).
    - zod 4's default messages are written for developers and never name the field, and the API shows the first message to the user. Plain-language messages are therefore set globally through `z.config({ customError })`: on the server they name the field (`lib/validationMessages.ts`), in client forms they do not (`lib/zodMessages.ts`). A message written in a schema always takes precedence.
    - Advisory cleared; `npm audit --omit=dev` now reports only the uuid and react-router items below.
- **uuid < 11.1.1 (moderate, via exceljs)**: affects v3/v5/v6 called with a caller-supplied buffer; exceljs never does that. Not reachable. Revisit when exceljs updates; `--force` would downgrade exceljs to 3.x.
- **react-router (moderate: open redirect through a backslash in `<Link>`/`navigate`; SSR deserialisation)** (resolved 2026-12-04: upgraded to react-router 7.18.7; the client audit reports no vulnerabilities):
  - SSR is not used.
  - The only non-literal redirect targets come from router history state, which a crafted link cannot set. They now also pass `safeInternalPath()`, which refuses anything but a same-origin path.
  - Upgrade with the next client dependency round.

## D-026 Email invitations, account emails, and one-time links in the URL fragment — Accepted (2026-11-29)

- **Invitations**:
  - **Secret handling**: a member manager invites an email address with a role. The link's secret is generated, emailed, and forgotten: only its SHA-256 is stored, and the inviter never sees it (the D-007 rule for voting links).
  - **Lifetime**: an invitation lasts 7 days, works once, and allows one pending invitation per person.
  - **Resend** rotates the secret, so the old link dies. Resends have a 1-minute cooldown and a cap of 5 sends.
  - **Revocation and failure**: managers can withdraw a pending invitation. If the email cannot be sent, the invitation is removed rather than left unreachable.
- **Accepting**:
  - A new person creates their own account (12-character rule).
  - Someone who already has an account must give **that account's current password**. Possession of an emailed link alone can never attach a stranger's account (the same rule as registration, D-020). The existing account's name, password and other memberships are untouched.
  - The claim is atomic (`PENDING → ACCEPTED` in the transaction that creates the membership), so concurrent acceptances produce exactly one membership.
  - A wrong password answers **403** `WRONG_PASSWORD`, not 401, because the web app treats any 401 as "your session ended" and would sign out a person who is already signed in elsewhere.
- **Who may invite**: the same people and limits as adding a member: `org.members.manage` / `committee.manage`, within `canManageRole`. The invitee list (emails) is visible only to them.
- **Adding with a password stays**: it is the path for servers without email, and for people without an inbox. The UI puts "Invite by email" first whenever email is configured.
- **Account emails** (`lib/accountEmail.ts`) use the D-009 EMAIL provider's new `sendEmail`.
  - **Contents**: invitations, password reset links (until now never delivered, so reset did not work in production), and approval or rejection of a registration to its owners.
  - **Approval and rejection** are best-effort. The decision always stands, and the outcome is audited as counts.
  - **Password reset** answers identically whether or not the account exists, and is sent without awaiting, so its timing reveals nothing either.
- **One-time secrets go in the URL fragment** (`/invite#…`, `/admin/reset-password#…`):
  - browsers never send the fragment to a server, so it cannot reach the static host's logs or a `Referer` header;
  - the page reads it, removes it from the address bar and history, and posts it in a request body;
  - the API never has these secrets in a URL path.
- **Development**: the dev log adapter logs that an account email was sent, never its content, so invitation links cannot be followed locally. Use "Add with password" locally, or configure Resend's test mode.

## D-027 Email distribution through Resend: platform account or the organisation's own, within daily limits — Accepted (2026-12-01)

- **Two ways to email voting links**, chosen per organisation in Organisation profile > Email (owners and admins only):
  - **The platform's email** (default): the platform's Resend account (`EMAIL_FROM`), shown with the organisation's name ("Hillside School <elections@platform>"). Replies go to the organisation (its reply-to setting, else its contact email).
  - **Our own Resend account**: the organisation's API key and an address on its own verified domain, with its own allowance.
  - If an own-account setup is incomplete, or its key can no longer be read, email is **unavailable** for that organisation, with the reason shown. It never silently falls back to the platform account, because the organisation chose otherwise.
- **Credentials**:
  - The API key and the webhook secret are write-only. Each is stored with AES-256-GCM under a key derived from `TOKEN_ENCRYPTION_KEY` for this purpose, with the organisation id as authenticated data, so a ciphertext copied to another organisation does not open.
  - Only a hint (`re_…AbCd`) is ever returned. Neither the key nor the secret appears in responses, audit metadata or logs.
  - Switching back to platform email deletes them.
  - Rotating `TOKEN_ENCRYPTION_KEY` makes them unreadable, and the organisation re-enters them.
- **Resend API behaviour, from its documentation (read 2026-12-01)**:
  - an explicit `User-Agent` on every request (requests without one are refused with 403);
  - `Idempotency-Key: voting-link-<tokenId>-EMAIL`, so a retried request never delivers a link twice (keys are honoured for 24 h);
  - pacing at about 8 requests/s per account, under the default 10/s per team;
  - `429 rate_limit_exceeded` retried up to twice, with the same key;
  - `reply_to` (the documented field name).
- **Daily limits** (Resend's free plan allows 100 emails a day; `daily_quota_exceeded` resets at 00:00 UTC):
  - **Configuration**: an account with a known limit (`RESEND_DAILY_LIMIT` for the platform; a per-organisation field for own accounts) stops *before* reaching it.
  - **Shared-account reserve**: on the platform account, `RESEND_ACCOUNT_EMAIL_RESERVE` (default: 10%, at most 10) is kept for password resets and invitations. Its usage is counted across all organisations, deliberately outside the tenant RLS scope: it is a single number and no row data.
  - **Who waits, and how**:
    - The worker checks capacity **before creating a voter's link**.
    - A voter reachable only by email waits (`notBefore`) with their existing link untouched; no voter is failed and no link is created.
    - With other channels chosen, those still go out and the reason notes that email waited.
  - **Safety net**: if Resend reports the quota exhausted anyway (for example, the account is used elsewhere), the account pauses until the reset and the voter is re-queued, not failed. Their new link was never delivered, so it is voided. The previous link was already replaced when the new one was created, so the voter has no working link until the retry, which happens automatically after the reset.
  - **Visibility**: the send preview shows emails needed against emails left today, and the pause.
- **Delivery events**:
  - **Endpoints**: `POST /api/webhooks/resend` (platform, `RESEND_WEBHOOK_SECRET`) and `POST /api/webhooks/resend/org/:organizationId` (the organisation's stored secret).
  - **Signature verification**: Svix signatures, verified as Svix documents them (HMAC-SHA256 over `id.timestamp.raw body`, keyed with the base64 part of `whsec_…`; any listed `v1` signature may match). The **5-minute replay window is our choice**, since Svix leaves it to the receiver. The raw body is kept only for `/api/webhooks/*`.
  - **Scope**: an event may update only a message sent through that same account (platform: provider `resend`; own: provider `resend-org` *and* that organisation). An unknown organisation, one without a secret, and a bad signature all get the same 401.
  - **Status order**: statuses move forward only (`sent < delayed < delivered < bounced/failed/suppressed < complained`), so a late or replayed event cannot move a status backwards.
  - **Undeliverable links**: when every channel of a link is undeliverable, the link is voided and the voter shown as failed, with a hint, so "retry failed" sends a fresh one.
- **Account emails** (invitations, resets, approvals) stay on the platform account.

## D-028 Platform settings, platform-wide user management and billing placeholders — Accepted (2026-12-03)

- **Platform settings**:
  - One row (`platform_settings`, enforced by a CHECK constraint) holds:
    - whether organisations may register themselves;
    - a support email, shown on the sign-in page;
    - a workspace announcement, shown at the top of every organisation workspace.
  - Every member of platform staff can read them; only platform super admins change them (`platform.settings.manage`). Every change is audited (`PLATFORM_SETTINGS_UPDATED`, with the names of the changed fields).
  - `PUBLIC_REGISTRATION_ENABLED=false` still closes registration whatever the setting says, so the operator keeps a hard switch.
  - The same values, without the update details, are public at `GET /api/public/platform`: nothing in them is secret.
- **Users across the platform** (super admins only):
  - Search every account and see its organisations and roles.
  - Deactivate or reactivate an account, for example a compromised or abusive one:
    - deactivation deletes the account's sessions, and every request already re-checks the account, so it is signed out at once;
    - memberships are kept, so reactivation restores the same access;
    - nobody changes their own account;
    - the service refuses to deactivate the last active super admin.
- **Monitoring is counts only**:
  - Activity reports daily sign-ins, failed sign-ins, new organisations, elections opened, ballots cast and messages sent or failed, in UTC days.
  - Messaging monitoring shows provider configuration (never a secret), the platform email allowance and delivery counts by channel and status.
  - No voter, recipient, message content, ballot or result leaves these endpoints. A test searches their output for a voter's name, number and an error message.
- **Billing placeholders**:
  - `plans` (a seeded default plan, `free`) and `organization_subscriptions` (none means the default plan), with fields for a future payment provider's ids.
  - Nothing charges and nothing enforces limits: `plans.limits` is read by nothing yet.
  - The console shows each organisation's plan, and the organisation sees it in Organisation settings > Workspace.
- **Tenant RLS for these tables**: read-only for `platform_app`, since organisations can read settings and plans and only their own subscription. Only the console, outside any tenant scope, writes them.

## D-029 Workspace addresses carry the organisation (`/o/:orgSlug/...`) — Accepted (2026-12-03)

- Completes D-005's frontend half: every workspace page is `/o/:orgSlug/<page>`, so a link names its organisation and can be shared between members.
- The address decides the organisation, but only among the signed-in person's memberships. An unknown slug, or one they do not belong to, shows "Organization not found" with their own organisations. The server still checks membership on every request.
- Old `/admin/<page>` addresses (bookmarks, emails, sign-in redirects) and `/o` go to the same page in the remembered organisation (`/admin/users` → `members`).
- Whenever the organisation changes, through the switcher, a link or the back button, the previous organisation's cached data is dropped before anything renders.
- The election stays a choice within the workspace (sidebar, remembered per organisation); it is not part of the address.

## D-030 Refresh-token rotation keeps the previous token for 30 seconds — Accepted (2026-12-04)

- **Problem**: refresh tokens rotate on every use, and the old session was deleted at once. If the page was reloaded or closed while a refresh was in flight, the server had already rotated the token but the browser never stored the new cookie, so the next load sent the deleted token and the person was signed out. Two tabs refreshing at once could hit the same race. The client's single-flight guard only covers calls within one page.
- **Choice**: on rotation the old session is marked `rotatedAt` and its expiry cut to at most 30 seconds later (`REFRESH_ROTATION_GRACE_MS`), instead of being deleted.
  - Within that window the old token still exchanges for a new session.
  - After it, the old token is refused like any expired session.
  - Only the first rotation sets the window, so reusing the old token cannot extend it.
  - Account deactivation, password reset and expiry still apply inside the window.
- **Sign-out** deletes the session and the person's rotated sessions still in their window, so no replaced token stays usable; their other devices stay signed in.
- **Housekeeping**: creating a session deletes the person's expired sessions.
- **Trade-off**: someone who stole a refresh token could still use it for up to 30 seconds after the real owner's refresh. Previously the window was zero, but the theft itself remains the problem, and the cookie is httpOnly, path-restricted and Origin-checked. Detecting reuse after the window, by revoking the whole family, is a possible later hardening.

## D-031 Sign-in ignores email letter case; accounts that differ only by case are told apart safely — Accepted (2026-12-04)

- **Before**: sign-in compared the email exactly, so `Ann@x.org` could not sign in as `ann@x.org`. Every account the platform creates is already stored in lowercase, and password reset, invitations and registration already matched any case. Accounts carried over from the original system may be mixed case, and in principle two accounts can differ only by case.
- **Sign-in**: surrounding spaces are trimmed, and the address is matched ignoring case among active accounts.
  - One match: that account.
  - Several (case twins):
    - the exact spelling wins;
    - otherwise the single account whose password matches;
    - anything still ambiguous is refused exactly like a wrong password.
  - The response never reveals which case applied.
- **Password reset**: with case twins, only an exact spelling gets a link (never an arbitrary twin). The public answer is the same either way.
- **The seed**: the first-admin seed lowercases its email and finds an existing account in any case.
- **Duplicate report**: `server/scripts/find-duplicate-contacts.ts` (renamed from `find-email-case-duplicates.ts`; read-only, masked output) lists case twins, to be run on a copy of the migrated data in Phase 13.
- **Superseded in part by D-034**: case twins can no longer exist, so sign-in and reset simply look up the one account.

## D-032 Access tokens renew silently; the profile is re-read while the workspace is open — Accepted (2026-12-04)

- **Silent renewal (bug found)**: access tokens last 15 minutes, and the client signed the person out on the first 401. Anyone working longer than 15 minutes was sent back to the sign-in page, mid-task.
  - Now any request refused with 401 renews the session from the refresh cookie (single-flight) and is retried once.
  - Only a failed renewal signs the person out.
  - Sign-in, renewal and sign-out requests never trigger a renewal.
- **Profile re-read**: roles and memberships changed by someone else used to reach the navigation only after a reload. The signed-in profile is now re-read when the tab comes back into view (at most every 15 seconds) and every minute while it is visible.
  - It is applied only when something changed, so nothing re-renders needlessly.
  - A removed membership leaves that workspace ("Organization not found").
  - The server already applied changes immediately; this is the UI catching up.

## D-033 Schedules are entered and shown in the organisation's time zone — Accepted (2026-12-04)

- The election's opening and closing times are typed and shown as wall-clock time in the **organisation's** time zone (Organisation settings), not the device's.
- This applies to the schedule fields and their summary, the sidebar election card, the dashboard's "Closes …" and the hourly activity chart.
- **Conversion** (`client/src/lib/datetime.ts`) uses `Intl` only:
  - a time skipped by a daylight-saving change moves forward by the gap;
  - an autumn time that occurs twice means its first occurrence.
- The server still stores UTC.
- Audit timestamps and similar "when did this happen" times stay in the viewer's own time zone.

## D-034 One account per email, one voter per phone number in an election — Accepted (2026-12-04)

- **Accounts**: the database allows only one account per email ignoring letter case (unique index on `lower(email)`). Sign-in and password reset look up that one account; the case-twin handling of D-031 is removed.
- **Voters**: two voters on the same election's roll can never share a phone number.
  - Numbers are compared as they are dialled (the international number, D-035): `0803 123 4567`, `2348031234567` and `+234 803 123 4567` are one number.
  - Stored as `voters.phoneKey`, unique per election. Voters without a phone are not affected, and the same number may appear in different elections.
  - Adding or editing a voter onto a number already on the roll is refused (409, `PHONE_IN_USE`) with the other voter's name and number. Import reports such rows as invalid, naming the other row or voter.
  - Copying an election with its roll keeps each phone and its key.
- **Why**: a voting link goes to the phone. Two voters on one number means one person receives both links, so one person could cast two ballots.
- **Trade-off**: family members or colleagues who share a phone cannot both be on one roll with that number. One of them needs their own number, or no phone (and an email instead).
- **Existing data**: migration `20261205000000_unique_contacts` stops with a clear message if accounts share an email or voters on one roll share a phone. `server/scripts/find-duplicate-contacts.ts` lists them (masked) so they can be fixed first; every statement in the migration can safely run again. The backfill reads numbers written without a country code with the organisation's default calling code, else 234.
- **Not done**: voter email addresses may still be shared within an election.

## D-035 Voter phone numbers from any country, checked and stored in international form — Accepted (2026-12-04)

- **Before**: numbers were stored exactly as typed and turned into an international number only when a message was sent, always assuming Nigeria (`WHATSAPP_DEFAULT_COUNTRY_CODE`, default 234). The organisation's own "default country calling code" setting was not used. A member abroad entered the local way (a UK `07911 123456`) became `+234 7911 123456`: their link never arrived, and could reach a stranger with that number. Typos were found only when sending failed.
- **Now** (`server/src/lib/phoneKey.ts`, library `libphonenumber-js`, pinned):
  - every number is turned into its full international form when it is added, edited or imported, and checked against that country's numbering rules;
  - numbers in any country are accepted with their country code (`+44 7911 123456`, `0044…`, or `447911123456` without the plus);
  - numbers without a country code use the **organisation's** default calling code, else `WHATSAPP_DEFAULT_COUNTRY_CODE`, else 234;
  - a number that cannot exist is refused (400, `PHONE_INVALID`; in imports the row is listed) with advice to add the country code;
  - the voter's `phone` is stored as the international number, so admins see exactly what will be dialled, and SMS, WhatsApp and phone codes go to that number.
- Changing the organisation's default calling code later does not change numbers already stored.
- **Existing data** is not refused: old numbers keep working as before (sent with the old rules). `scripts/find-duplicate-contacts.ts` lists those that are not valid numbers so they can be corrected; editing a voter stores the checked number.

## D-036 A vote and its audit record are one transaction; production settings are checked at start — Accepted (2026-12-16)

- **Found by a load test** (1,000 voters at once): the `VOTE_CAST` audit row was written after the vote was committed. When no database connection was free, the audit write failed and 118 voters saw an error although their vote was recorded. Their retry then said they had already voted.
- **Now** the audit row is written inside the vote's transaction: both are saved or neither is, and the link stays usable if it fails. It holds no choices, so a secret ballot stays as before (D-022).
- Running out of database connections answers 503 "very busy, try again" instead of 500.
- **Production settings** (`server/src/lib/productionConfig.ts`): in production the server refuses to start with missing or malformed settings, instead of falling back to `localhost` voting links. Features that are off are warnings. Values are never printed.
- **Hosting**: free plan for the trial, paid (`starter`) before a real election; one instance (rate limits and the sending queue live in the process), manual deploys, Node 22, Frankfurt.
- **Accepted audit findings**: `npm audit` still lists `exceljs` and the packages it brings (`unzipper`, `uuid`, `glob`, `archiver`). The affected file-extraction code is used only by its streaming reader and writer; this server uses neither (it loads and writes workbooks in memory). The only offered fix is a downgrade to a very old version. `ts-node-dev` is a development tool.
