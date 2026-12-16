# Tenant Security — how organisations are kept apart

_Last updated: 2026-11-28 (after the Phase 16 security gate)._

Principle: **isolation is enforced by the server and the database, never by what the UI chooses to show.** Each layer below is designed to hold even if the layer above it has a bug.

## 1. Layers of enforcement

| # | Layer | Status | What it guarantees |
|---|---|---|---|
| L1 | **Composite foreign keys** (D-003) | ✅ Built (2.1) | A position, candidate, voter, token, vote or message log cannot be stored with an organisation different from its election's. A vote cannot reference a candidate from another position, or a position or voter from another election. Enforced by Postgres on every write, from any client. |
| L2 | **Audit-log organisation trigger** | ✅ Built (2.1) | Any audit row with an `electionId` gets that election's organisation, overriding whatever the caller sent, on insert and update. |
| L3 | **RLS enabled, no policies** (D-004a) | ✅ Built (2.1) | Supabase Data API roles (`anon`, `authenticated`) and any other non-owner role read and write **nothing**, even with table grants and a leaked anon key. |
| L4 | **Organisation and election resolver middleware** (D-005, D-017) | ✅ Built (2.3) | `resolveOrganization` admits an `:orgId` only through the caller's own ACTIVE membership. `resolveElection` loads `WHERE id = :electionId AND organizationId = :orgId`. Services then filter every record by that election. Foreign ids return **404**: no data, and no confirmation that the id exists. Inactive organisations are frozen (`requireActiveOrganization`), and their voting links are refused. |
| L5 | **Permission matrix** (D-006, D-018) | ✅ Built (2.2) | `requireOrgPermission(...)` on every org route, from `src/lib/permissions.ts`. Roles are re-read from the DB on every request; the JWT is identity-only. Platform roles are checked only on `/api/platform` and never grant org access. Member management follows `canManageRole`, with no self-changes, an always-one-owner rule under row locks, and no cross-org password resets. |
| L6 | **Tenant RLS policies** (D-004b, D-024) | ✅ Built (2.4) | Inside organisation routes every query runs as the non-owner role `platform_app` with `app.org_id` set in the same transaction, and per-table policies limit it to that organisation. A forgotten `where` returns only the caller's own rows. A write into another organisation is refused. With no organisation set the role sees nothing. Cross-organisation paths (sign-in, voting links, console, worker) keep the owner connection and rely on L4/L5. |
| L7 | **Credential secrecy** (D-007, D-023) | ✅ Built (7) | Links are minted by the distribution worker at send time and handed only to the provider; only hashes are stored; every link-revealing endpoint is gone; contacts are masked; provider errors are scrubbed. |

## 2. Rules for contributors

1. Every new table that holds organisation data gets `organizationId`. If it belongs to an election, it references `(electionId, organizationId) → elections(id, organizationId)`.
2. Every new table must `ENABLE ROW LEVEL SECURITY` in the migration that creates it. `tenancy-foundation.test.ts` fails otherwise.
3. Child rows copy `organizationId` from their parent row (election, voter, token), never from request input.
4. Never look a resource up by id alone in an org-scoped route. Include the org (and election) in the `where`.
5. Never return a raw voting token or voting URL from any admin endpoint, and never write one to logs, audit metadata, errors or exports. Only the distribution worker ever holds one, in memory, on its way to a provider.
6. Organisations are never deleted. They are suspended or archived (FK `RESTRICT`).

## 3. Known gaps (current)

| Gap | Risk | Closed by |
|---|---|---|
| Cross-organisation paths (voter link flow, webhooks, platform console, distribution worker) still use the owner connection | A missing `where` there is not caught by RLS. They are protected by L1, L4 and L5 and their own tests. | Possible later step: scope the voter flow to the token's organisation after lookup |
| `platform_app` may read every account row (needed to link an existing account by email when adding a member) | A forgotten `where` on `users` in an organisation route could list accounts of other organisations; it cannot change them | Documented (D-024) |
| Candidate photos are in a public bucket under predictable paths | Published material only; acceptable | Documented |
| Tally, bucket and snapshot tables have no `organizationId` column | Scoped through their election by the L6 policies | Closed (2.4) |
| Secret ballot residual risks (batch anonymity set, key + live access before counting, key rotation, receipt holders, host forensics) | Documented | D-022 |

## 4. Security test matrix (brief Phase 16)

| Requirement | Test | Status |
|---|---|---|
| DB rejects cross-organisation child rows | `tenancy-foundation`: voter / position / candidate / token / message log with a foreign org | ✅ |
| DB rejects cross-election references | `tenancy-foundation`: token/vote → voter of another election; vote → position of another election | ✅ |
| DB rejects candidate/position mismatch on votes | `tenancy-foundation` | ✅ |
| Every table has RLS | `tenancy-foundation` | ✅ |
| Non-owner DB role sees no rows | `tenancy-foundation` (role `rls_probe`) | ✅ |
| Audit rows attributed to the right tenant | `tenancy-foundation` (insert, missing org, spoofed org, update) | ✅ |
| Organisations with history can't be deleted | `tenancy-foundation` | ✅ |
| Voters cannot vote twice | `election-integrity` (baseline, kept green) | ✅ |
| Revoked / used / unknown tokens cannot vote | `election-integrity`, `access-control` (baseline) | ✅ |
| Voting outside the open window / locked election refused | `election-integrity`, `voting-schedule` (baseline) | ✅ |
| Reports never expose voter↔choice | `reports-and-privacy` (baseline) | ✅ |
| Tokens never appear in error logs | `log-redaction` (baseline) | ✅ |
| Org A cannot access Org B voters / elections / candidates / positions / results / reports / distribution / vote records / audit (reads and ~25 write endpoints) | `tenant-isolation` | ✅ |
| Org B ids inside Org A's own paths are refused | `tenant-isolation` | ✅ |
| Lists, exports, results and org audit never contain another org's rows | `tenant-isolation` | ✅ |
| Receipts only resolve within their own election | `tenant-isolation` | ✅ |
| One person, two orgs, different powers in each | `tenant-isolation` | ✅ |
| Org admin cannot access platform admin | `tenant-isolation` | ✅ |
| Platform admin cannot read org data or ballots without a membership; platform list has counts only | `tenant-isolation` | ✅ |
| Suspension freezes the workspace and refuses voters (audited); reactivation restores | `tenant-isolation` | ✅ |
| Role boundaries (officer < member < chair/owner; auditor read-only); role changes and removal apply immediately | `access-control` | ✅ |
| No self-escalation; admin cannot create owners; chair limited to committee roles; last owner kept under concurrency | `access-control` | ✅ |
| No cross-organisation account takeover via password reset; existing accounts linked unchanged | `access-control` | ✅ |
| Tokens carry no role; forged/tampered/alg-none JWTs refused | `access-control` | ✅ |
| Platform console: support view-only; only super admins manage staff; no self-change; console never shows voters, candidates or internal members | `platform-console` | ✅ |
| Platform audit contains no organisation-internal events | `platform-console` | ✅ |
| Health exposes no secrets | `platform-console` | ✅ |
| Election duplication is organisation-scoped (foreign → 404, auditor → 403); copies carry no links, votes or tallies | `election-config` | ✅ |
| Settings patch is strict; receipt prefix frozen after first ballot | `election-config` | ✅ |
| Self-registration is pending until approved, cannot hijack an existing account, never grants platform roles, can be disabled, and is rate-limited | `platform-console` | ✅ |
| Org admin cannot retrieve raw links or tokens via any endpoint, export or report; removed endpoints are 404 | `distribution` (captures every sent link and searches all of them) | ✅ |
| Tokens not in audit, message logs, campaign/recipient rows, or the stored token row (hash only) | `distribution` | ✅ |
| Tokens not in the server log | distribution end-to-end run (dev log adapter) | ✅ |
| Reminders only to eligible non-voters; resend/reminder rotates the link; undelivered link voided; retries idempotent | `distribution` | ✅ |
| Distribution cross-tenant 404, auditor 403, refused on locked/closed elections | `distribution` | ✅ |
| Delivery webhook requires a valid Twilio signature | `distribution` | ✅ |
| Expired election tokens cannot vote (past end time, paused, closed, archived, own expiry); refused links stay unused | `security-gate` | ✅ |
| Every route refuses outsiders (no session 401, other organisation 404, foreign record ids, read-only role 403, platform/org separation), victim data unchanged | `security-gate` (route inventory sweep) | ✅ |
| Rate limits on sign-in, password reset and voting links; forged forwarded address ignored | `security-gate` | ✅ |
| Redirect targets from history state stay inside the app | `safeInternalPath` (client) | ✅ |
| Invitation links: hash-only, never shown to the inviter, work once (also under concurrency), die on resend/withdraw/expiry; an existing account needs its own password | `invitations` | ✅ |
| Invitation routes swept like every route (outsiders 404, foreign invitation ids, auditor 403); invitation secrets searched for in every response and in server output | `security-gate` | ✅ |
| Password reset answers identically for unknown addresses; link delivered by email only | `invitations` | ✅ |
| Organisation email credentials: write-only, encrypted and bound to the organisation; never in responses, audit or rows; deleted when switching back; only owners/admins | `resend-email` + `security-gate` | ✅ |
| Platform settings: staff read, super admins write; audited; tenant role read-only; another organisation's subscription invisible | `platform-admin` + `security-gate` | ✅ |
| Platform activity and messaging monitoring are counts only (no voter name, number or message text) | `platform-admin` | ✅ |
| Platform user deactivation signs the account out at once; no self-change; the last super admin is kept | `platform-admin` | ✅ |
| Refresh rotation: the previous token works for 30 s only, cannot extend its window, is removed by sign-out, and is refused for a deactivated account | `session-refresh` | ✅ |
| Sign-in and reset ignore email case; the database refuses a second account with the same email in any case | `auth-email-case` | ✅ |
| Two voters on one roll never share a phone number in any format (add, edit, import, copy and the database) | `voter-phone-unique` | ✅ |
| Phone numbers are checked for their country and stored internationally; a number that cannot exist is refused, never guessed into another country | `voter-phone-unique` | ✅ |
| Certified result records: own organisation only (others → 404); no voter names in reports | `platform-admin` | ✅ |
| Resend webhooks: Svix signature verified (tampering, other secret, replay window); an organisation's webhook reaches only its own messages; statuses never move backwards | `resend-email` | ✅ |
| Daily email limits never fail voters or destroy their links; the shared allowance is counted across organisations | `resend-email` | ✅ |
| L6: a query with no `where` returns only the current organisation's rows (single, raw SQL, interactive and batch transactions; election-scoped tables too) | `tenant-rls` | ✅ |
| L6: writes into another organisation are refused or touch nothing; the role cannot bypass RLS; every table has a policy | `tenant-rls` | ✅ |
| L6 fails closed (role without organisation sees nothing); the scope never leaks to pooled connections and survives body parsing and uploads | `tenant-rls` | ✅ |
| L6: an account shared with another organisation cannot be changed or signed out from this one, even without the app check | `tenant-rls` + `access-control` | ✅ |
| Voters cannot vote outside their assigned election | `tenant-isolation` (other org's position refused, token stays unused) + L1 FKs | ✅ |
| OTP cannot be bypassed (no grant, forged, expired, other link/election, session-key-signed grant refused) | `otp` | ✅ |
| OTP limits: 5 wrong tries (also under parallel guessing), cooldown, daily cap; codes expire and work once | `otp` | ✅ |
| OTP codes never stored readable or audited; verification never consumes the link | `otp` | ✅ |
| Secret ballot: no voterId; no shared `xmin` between votes and tokens; no vote or tally timestamp equal to a token-use time | `secret-ballot` | ✅ |
| Secret ballot: sealed box unreadable; no receipt in the audit trail; no vote records; receipts reveal nobody; DB trigger refuses identified votes | `secret-ballot` | ✅ |
| Secret ballot: every accepted ballot counted exactly once under concurrency and mid-burst close | `secret-ballot` | ✅ |
| Secret-ballot reports expose no identities | `secret-ballot` + `reports-and-privacy` | ✅ |

## 5. Brief Phase 16 checklist — the gate

`tests/security-gate.test.ts` reads **every route from the Express router** (85 today), so a route added later is attacked too. It then sweeps them:
- without a session: every organisation and platform route → 401;
- as another organisation: every organisation route → 404, also with that election under the caller's own path;
- with another organisation's record ids inside the caller's own election: never succeeds;
- as an auditor: every write → 403, except one justified, documented read;
- as an organisation owner on platform routes → 403;
- as platform staff on organisation routes → 404.

Each sweep checks a digest of the victim's stored rows (21 tables, plus its accounts and sessions), which must be identical afterwards. The gate was checked against deliberate breaks: with permission checks disabled, or with tokens logged unmasked, it fails.

| Brief item | Where it is proven |
|---|---|
| Org A cannot access Org B's voters / elections / candidates / reports / distribution records | gate sweeps (all routes, path and record-id variants, data digest) + `tenant-isolation` + `tenant-rls` (DB level) |
| An organisation admin cannot access platform administration | gate (every platform route → 403) + `platform-console` |
| An organisation admin cannot retrieve raw voting links or tokens | gate: every readable response (JSON, CSV, XLSX, all report types) and platform responses are searched for every real minted token; `distribution` |
| Voters cannot vote twice | gate + `election-integrity` |
| Revoked tokens cannot vote | gate (revoked by the admin route) + `distribution` (rotation) |
| Expired election tokens cannot vote | gate: past end time, paused, closed, archived, and a link with its own past expiry. None is consumed and no ballot is added |
| Voters cannot vote outside their assigned election | `tenant-isolation` + L1 composite FKs + L6 |
| Unauthorised users cannot manage elections | gate (no session → 401; auditor → 403 on every write; outsiders → 404) + `access-control` |
| OTP cannot be bypassed when required | `otp` |
| Rate limits work | gate: sign-in (11th → 429), password reset (6th → 429), voting links (601st → 429); a forged left-hand `X-Forwarded-For` does not reset the count. Also `otp` and `platform-console` (registration) |
| Reports do not expose secret ballot identities | `secret-ballot` + `reports-and-privacy` |
| Platform and organisation roles remain separate | gate (platform super admin → 404 on every organisation route; owner → 403 on every platform route) + `tenant-isolation` |
| Token values are not exposed in logs | gate: server stdout/stderr captured across send, resolve, cast, double cast, invalid ballot, unknown link and closed election, then searched for each token and its prefix; `log-redaction` |

**Not covered by automated tests (production readiness, needs real infrastructure or people)**:
- load test of casting under concurrency at election scale (correctness under concurrency *is* tested in `secret-ballot` / `access-control`);
- backup and restore drill;
- provider sandbox end-to-end (Twilio/Resend);
- external review of the secret-ballot design (D-022).
