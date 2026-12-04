# Implementation Roadmap — Election Management Platform

Status keys: ✅ done · 🟡 in progress · ⬜ not started · ⏸ blocked / needs owner decision.

Rule for every increment: the project builds, **all existing tests stay green**, new behaviour gets tests, and the docs (`CHANGELOG`, `PROGRESS`, this file) are updated before moving on. A feature is "done" only when backend, DB and UI are wired end to end.

The numbering follows the project brief's phases. Increments within a phase (2.1, 2.2, …) are the units of work.

```
P0 protect ─▶ P1 audit ─▶ 2.1 data tenancy ─▶ 2.2 identity & roles ─▶ 2.3 scoped API ─┬─▶ P12a workspace UI
                                                                                      ├─▶ P3/P4 platform admin + onboarding
                                                                                      ├─▶ P6 multi-election mgmt
                                                                                      └─▶ 2.4 tenant RLS policies
P6 ─▶ P9 ballot secrecy ─▶ P7 distribution (needs 2.3, P9 token rules) ─▶ P8 OTP ─▶ P10 reports per org
All ─▶ P13 IDA migration rehearsal ─▶ P16 security test pass ─▶ production readiness review (owner approval)
```

---

## Phase 0 — Protect the existing project ✅
Separate clone with no remote; original fingerprint verified unchanged; secrets not copied; infrastructure coupling removed (D-001, D-015).

## Phase 1 — Baseline audit ✅
`BASELINE_AUDIT.md`. Baseline verified: tsc ✅, client build ✅, migrations ✅, 76/76 tests ✅.

## Phase 2 — Multi-tenancy

### 2.1 Data-layer tenancy ✅
- `Organization` model (profile, type, status, locale, timezone, phone country, branding JSON).
- `organizationId` on `elections` and every election-owned table that holds people or ballots, with **composite FKs** guaranteeing consistency (D-003). The FKs also close the baseline integrity gaps G7.
- Legacy backfill into one generic organisation (D-012). Audit-log organisation filled by trigger from the election.
- RLS enabled on every table with no policies (D-004a) to block the Supabase Data API.
- Transitional shim keeps the current single-org API working (D-013).
- **Outcome**: the DB cannot store cross-tenant inconsistencies; IDA data maps onto one org; nothing visible changes.

### 2.2 Identity, memberships, permission matrix ✅ (2026-11-23)
- `User.platformRole`; `OrganizationMembership`; org roles and permissions matrix (D-006); backfill memberships from legacy `User.role`.
- `requireAuth` loads memberships; `requireOrgPermission(...)`; JWT stays identity-only (roles re-read per request, as today).
- Seed creates a **platform** super admin from env.
- Tests: role matrix; platform role ≠ org access; membership in Org A ≠ access to Org B.

### 2.3 Organisation-scoped API ✅ (2026-11-23)
- Routes `/api/orgs/:orgId/...` and `/api/orgs/:orgId/elections/:electionId/...` (D-005); tenant resolver middleware; remove `getCurrentElection()` and all `/current` routes and the shim.
- Receipt lookup, vote records, reports, audit log all scoped by org and election (fixes G5, G14).
- Voter-facing endpoints unchanged in shape (the token identifies election and org); resolve returns org branding.
- Tests: **cross-tenant suite** for every resource type (voters, elections, candidates, positions, reports, audit, distribution, results) → 404, never 403-with-data.

### 2.4 Tenant RLS policies ✅ (2026-11-28, D-024)
Dedicated `platform_app` DB role, switched to with `app.org_id` set in every transaction of an organisation route, and policies per table (D-004b). `tests/tenant-rls.test.ts` runs deliberately unscoped queries and shows that the DB returns only the caller's rows.

## Phase 3 — Platform administration ✅ (core 2026-11-23; completed 2026-12-03, D-028): console with overview, approval queue, organisations, staff, platform audit, health; platform settings (registration, support email, workspace announcement); users across the platform (search, deactivate/reactivate); activity and messaging monitoring (counts only); billing placeholders (`plans`, `organization_subscriptions`).
Platform dashboard (org counts, election activity *counts only*), organisation list/detail, approve/reject/suspend/reactivate (suspension blocks org admin mutations **and** voting, audit-logged with reason), platform users and roles, platform audit log, system health (DB readiness, messaging provider status), messaging provider configuration status (no secrets displayed). Billing: schema placeholders (`Plan`, `Subscription`) designed but not built.

## Phase 4 — Organisation registration and workspaces ✅ (2026-11-29): public registration → approval (owners emailed on approval or rejection) → workspace; organisation profile + logo; member invitations by email (D-026).
Public "register your organisation" form → `PENDING_APPROVAL`; or created directly by platform admin. On approval the registrant becomes `ORG_OWNER`. Slug uniqueness and reserved slugs. Logo upload to `org-logos/{orgId}`. Invitations for org members (email via D-009 email adapter; until email exists, a one-time invite code shown once to the inviter, hashed at rest).

## Phase 5 — Organisation roles UI ✅ (2026-11-29): Members & committee page and API; email invitations with role, resend, withdraw; add-with-password fallback.
Members page, invite/assign/remove, electoral committee view (chair/members), last-owner protection, every change audit-logged.

## Phase 6 — Configurable election management ✅ (2026-11-24): settings (receipt prefix, voter ID/group labels, instructions), org time zone and name everywhere, elections page, duplication. Ballot secrecy, OTP and channels move with Phases 9, 8 and 7 (D-021).
Create/list/switch/duplicate elections per org; settings in a typed `ElectionSettings` (ballot secrecy, OTP mode, channels, instructions, receipt prefix, voter custom fields replacing IDA's "ward"); editing locks by lifecycle stage (existing rules preserved: ballot freeze, lock, close→certify). Existing lifecycle, lock and certification logic reused unchanged.

## Phase 7 — Secure voter link distribution ✅ (2026-11-26): hash-only links minted at send time, campaigns + worker, Twilio SMS/WhatsApp + Resend email adapters, signed delivery webhook, every link-revealing path removed. Email per organisation (platform account or the organisation's own Resend), daily-limit handling and the Resend delivery webhook added 2026-12-01 (D-027). Pending: Termii/Meta adapters, live-provider trial.
Provider adapters (D-009); campaigns and recipients queue (D-008); hash-only credentials, rotate on resend (D-007); delivery-status webhook (fixes G3); masked contacts; reminders only to eligible non-voters; idempotent retries; remove every link-revealing endpoint and UI. Tests: no API response, export, log line or audit row contains a token or voting URL (scan with the capture adapter's known tokens).

## Phase 8 — Optional phone OTP ✅ (2026-11-27): per-election `otpMode`, keyed-hash codes, attempt/resend/IP limits, link-bound ballot grant, voter phone step.
Per-election `OTP_REQUIRED`; OTP challenge model; send/verify/resend limits; IP + token rate limits; ballot-access grant (D-010). Tests: OTP cannot be bypassed; OTP doesn't consume the token; brute-force lockout.

## Phase 9 — Ballot privacy and integrity ✅ (2026-11-25): secret-ballot mode via sealed ballot box + batch counting (D-022), DB trigger backstop, secrecy-aware receipts/records/UI; open mode unchanged.
`ballotSecrecy` (D-011); secret-mode vote storage, audit and receipts; Vote Records disabled in secret mode; tests proving no voter↔choice join path exists in secret elections. `castVote` integrity logic is kept intact and only extended.

## Phase 10 — Analytics, reports, certification per org ✅ (2026-12-03): reviewed item by item against the brief. Added eligible voters (active), eligible voters not yet voted, position-level turnout (also on results certified earlier, without rewriting their snapshot), and the organisation's certified result records with each election's official results PDF. Reports in PDF, Excel and CSV carry the new figures; no report names a voter.
Existing analytics engine and report renderers reused; organisation branding on PDFs (logo, name) replaces hardcoded IDA; secret-ballot privacy tests extended.

## Phase 11 — Database architecture ✅ (design) / ongoing
Covered by 2.1 (done), 2.2, 2.4, 7, 8, 9 schema work. See `ARCHITECTURE.md` §Data model.

## Phase 12 — Frontend experience ✅ (2026-12-03; clicked through in a browser at desktop and phone widths)
- 12a Workspace shell: ✅ org switcher, election switcher, "new election", permission-based navigation, org-branded chrome, scoped API, workspace addresses `/o/:orgSlug/...` (D-029), Organisation settings (Profile, Email, Workspace), platform announcement banner.
- Remaining IDA artwork (favicons, app icons, link preview, the "I have voted" card's crest) replaced with the neutral platform mark; the card uses the organisation's own logo when it has one.
- 12b Platform admin shell `/platform/...`.
- 12c Voter flow: org-branded, OTP step, secret-ballot copy.
- Reuse the existing component library and design tokens; brand colour per org via CSS variables.

## Phase 13 — Migrate IDA into the platform ⬜ (needs 2.x, 6, 7)
Rehearsal procedure (never against IDA production):
1. `pg_dump` of IDA (by the owner) → restore into a **new** Supabase project or local DB.
2. `prisma migrate deploy` → legacy organisation created and backfilled (D-012).
3. `claim-legacy-organization --slug ida --name "Igarra Development Association"` → rename, set timezone/country, map memberships.
4. Clear `tokenEncrypted` (D-007); verify counts (voters, candidates, positions, tokens, votes, audit rows, snapshots) match the dump; verify certified snapshots unchanged byte-for-byte.
5. Candidate photos: copy bucket objects to `orgs/{orgId}/candidates/...` and rewrite `photoUrl`.
6. Owner acceptance; only then any production decision (explicit approval required).

## Phase 14/15 — Process and documentation (continuous)
Docs maintained per increment: `CHANGELOG`, `PROGRESS`, this roadmap, `ARCHITECTURE`, `TENANT_SECURITY`, `DECISIONS`.

## Phase 16 — Security test pass ✅ automated gate (2026-11-28); production-readiness items open
Every item in the brief's Phase 16 list maps to an automated test (`TENANT_SECURITY.md` §5). `tests/security-gate.test.ts` sweeps every registered route. Dependency audit done (D-025). Production readiness additionally requires: load test of cast-vote under concurrency, backup/restore drill, provider sandbox end-to-end, external review of the secret-ballot design.

---

## Open items needing the owner (not blocking current work)
| Item | Needed by |
|---|---|
| ~~GitHub repository and first push~~ | Done 2026-12-03: `obende-m/Elections`, branch `platform/foundation`, pushed with the owner's approval |
| Separate Supabase project + Render service for the platform (free tiers) | Before a hosted demo (Phase 12) |
| Messaging provider accounts (sandbox/test credentials first) | Phase 7 |
| Check RLS on the **original IDA** Supabase project (baseline G6) | Recommended now; it affects the live system, not this repo |
