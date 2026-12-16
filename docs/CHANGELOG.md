# Changelog — Election Management Platform

Chronological record of every change made to the platform copy. The IDA original (`IDA_ELECTIONS`, commit `33dee64`) is never modified. Work through 2026-12-03 is committed on the branch `platform/foundation` and pushed to `obende-m/Elections` on the owner's instruction.

---

## 2026-12-16 — Deployment preparation

- **Fixed**: under heavy load a voter could see an error although their vote was recorded. The vote and its audit record are now one transaction (D-036).
- The server refuses to start in production with missing or malformed settings (`lib/productionConfig.ts`).
- Overload answers 503 instead of 500; idle connections are kept longer than the hosting proxy's.
- `render.yaml`: free plan for the trial (paid before a real election), Frankfurt, one instance, manual deploys, `npm ci`, the missing Resend settings. Node 22 is pinned.
- `DEPLOYMENT.md` rewritten for the platform, with a section for a free trial without a domain.
- Safe dependency updates (`cross-spawn`, `semver`).

**Tests**
- Run as a database user without superuser rights, like a hosted database's: 19 migrations, no drift, **239/239** ✅.
- `e2e/smoke.mjs` **79/79** ✅, including a voter on a phone-sized screen.
- Load test on the production build, local database, 10 connections: 1,000 voters at 50 at once, 3,000 at 300 and 3,000 at 1,000. Every vote was confirmed and counted exactly once, double submissions included; about 30–50 complete voters a second.

---

## 2026-12-04 — Voter phone numbers from any country

**What & why**: members of one organisation can live in different countries (D-035). Numbers were stored as typed and always read as Nigerian when sending, so a member abroad entered the local way never got their link, and it could reach a stranger.

- Numbers are checked and stored in international form on add, edit and import (`lib/phoneKey.ts`, `libphonenumber-js` 1.13.17 pinned). Any country with its code; numbers without one use the organisation's default calling code (until now unused), else the server's, else 234.
- A number that cannot exist is refused with advice to add the country code (`PHONE_INVALID`; listed in import reports).
- Messages and phone codes go to the stored international number.
- The upgrade's backfill uses each organisation's calling code; the duplicate report also lists numbers that are not valid.
- Admin screens explain the country code (voter form, import, organisation settings).

**Tests**: fresh DB, 19 migrations; no drift; **`npm test` 234/234** ✅ (5 new in `voter-phone-unique`). Client typecheck and build ✅.

---

## 2026-12-04 — One account per email; no shared phone numbers on a roll

**What & why**: the owner asked that accounts never share an email and voters never share a phone number (D-034). A voting link goes to the phone, so two voters on one number would let one person cast two ballots.

- **Accounts**: unique index on `lower(email)`; sign-in and reset look up the single account (the D-031 twin handling is removed).
- **Voters**: new `voters.phoneKey` (the number as dialled, `lib/phoneKey.ts`), unique per election. Add, edit and import refuse a number already on the roll with a clear message; copying an election keeps the keys. A simultaneous duplicate is answered 409, not 500.
- **Migration** `20261205000000_unique_contacts` backfills the keys and stops with a clear message if existing data has duplicates; `scripts/find-duplicate-contacts.ts` (renamed from `find-email-case-duplicates.ts`) lists them, masked.
- Test voters now each get their own phone number.

**Tests**
- Server: fresh DB, 19 migrations; no drift; **`npm test` 229/229** ✅ (new `voter-phone-unique`, 6 tests; `auth-email-case` updated).
- The migration was checked against an account pair and a phone pair: it stops with the message each time, and applies once they are fixed.

---

## 2026-12-04 — Sign-in email case, schedule time zone, role changes, link previews, end-to-end script, react-router 7

**What & why**: the owner asked for the open smaller items to be fixed. While doing so, a bigger bug turned up: the client signed people out 15 minutes after signing in (D-032).

- **Sign-in ignores email letter case (D-031)**:
  - an exact spelling wins among accounts that differ only by case, else the one whose password matches; anything ambiguous is refused;
  - password reset gives a link only to an exact spelling when such accounts exist;
  - the seed lowercases its email;
  - new read-only `server/scripts/find-email-case-duplicates.ts` (renamed `find-duplicate-contacts.ts` in the next entry).
- **Schedules in the organisation's time zone (D-033)**: the schedule fields, the summary, the sidebar card, the dashboard countdown and the activity chart. DST gaps and repeated hours are handled.
- **Role changes appear without a reload (D-032)**: the profile is re-read on tab focus and every minute while visible, and applied only when it changed.
- **Silent session renewal (D-032)**:
  - a 401 renews the session once and retries the request;
  - before this, the client signed people out 15 minutes after sign-in;
  - checked in a browser by invalidating the access token mid-session: two refused requests led to one renewal, both were retried successfully, and the person stayed signed in.
- **Link previews**: with `VITE_PUBLIC_SITE_URL` set, the build writes absolute `og:image` and `og:url` (`vite.config.ts`); `client/.env.example` and `DEPLOYMENT.md` document it.
- **End-to-end script, rebuilt in the repository (`e2e/`)**: the old scripts lived in temporary files that were cleaned up, and used endpoints removed in Phase 7.
  - **API checks** follow the current flow: sign-in in a different case, workspace data, analytics fields, send preview, reports, certified records, console endpoints, no voting link in any response, an optional voter casting once.
  - **Browser walk-through**, desktop and phone: every workspace and console page; redirects; the unknown-organisation page; reload during refresh; the schedule time-zone note; the announcement round trip; an optional phone voter.
  - Refuses non-local targets unless `E2E_ALLOW_REMOTE=1`.
- **react-router 7.18.7** (from 6.30): the client audit now reports no vulnerabilities (it reported one high and one moderate before). No code changes were needed.

**Tests**
- Server: fresh DB, 18 migrations; no drift; **`npm test` 223/223** ✅ (new `auth-email-case`, 5 tests).
- Client typecheck and build ✅. `npm audit`: client 0 vulnerabilities.
- Time-zone conversion checked for Lagos, London (summer and winter), New York (spring gap, autumn repeat), Kolkata and UTC.
- `e2e/smoke.mjs` against the local demo: **79/79**; the phone voter flow passed in the run before (one unused demo link was left for the final run).

---

## 2026-12-04 — Reloading during a session refresh no longer signs people out

**What & why**:
- **The problem**: refresh tokens rotate on every use, and the old one was deleted at once. A reload, or a closed tab, while a refresh was in flight left the browser holding the deleted token, and the person was signed out. Found during the 2026-12-03 browser click-through.
- **The fix**: the previous token now stays valid for 30 seconds after rotation (D-030).

**Database** (migration `20261204000000_session_rotation_grace`, additive): `sessions.rotatedAt`; an index on `sessions.userId`.

**Server**
- `auth.service.ts`:
  - rotation marks the old session and shortens its expiry instead of deleting it;
  - sign-out also removes the rotated tokens it replaced;
  - expired sessions are removed when a new one is created.
- New `tests/session-refresh.test.ts` (6 tests): a racing reload stays signed in; concurrent refreshes succeed; the old token is refused after the window and cannot extend it; sign-out removes replaced tokens but not other devices; a deactivated account is refused inside the window; expired sessions are cleaned up.

**Tests**
- Fresh DB: 18 migrations; no drift; **`npm test` 218/218** ✅.
- Browser: a reload forced at the moment the refresh request left, repeated 15 times, signed the person out 0 times.

---

## 2026-12-03 — Phases 3, 10 and 12 completed

**What & why**: The owner asked for Phases 3, 10 and 12 to be finished.
- **Phase 3**: the console gains settings, platform-wide users, activity and messaging monitoring, and billing placeholders (D-028).
- **Phase 10**: analytics now cover every figure in the brief, and certified result records are listed.
- **Phase 12**: workspace addresses name the organisation (D-029), Organisation settings has tabs, and the UI was clicked through in a real browser for the first time.

**Database** (migration `20261203000000_platform_settings_billing`, additive):
- `platform_settings` (one row);
- `plans` (seeded `free` default);
- `organization_subscriptions`;
- enum `SubscriptionStatus`;
- RLS read-only for the tenant role.

**Server**
- **Created**:
  - `modules/platform/platform.settings.ts`: settings, a 10 s cache, the environment override, audit.
  - `modules/platform/platform.monitoring.ts`: activity in UTC days, messaging status, user search and deactivation.
  - `modules/analytics/certifiedResults.ts`.
  - `tests/platform-admin.test.ts` (9 tests).
- **Modified**:
  - `platform.routes.ts`: `/activity`, `/messaging`, `/users`, `/users/:id/status`, `/settings`.
  - `platform.console.ts`: organisation detail shows the plan and email mode; health reads the registration setting.
  - `registration.routes.ts`: uses the setting; adds `GET /api/public/platform`.
  - `permissions.ts`: `platform.settings.manage` (super admins).
  - `analytics.service.ts`: `eligibleVoters`, `eligibleNotVoted`, per-position `ballotsWithChoice` and `turnoutPct` (derived on read for older snapshots, which stay byte-identical).
  - `report.*`: eligibility rows and turnout by position in PDF, Excel and CSV.
  - `org.routes.ts`: `GET /orgs/:orgId/certified-results`; `GET /orgs/:orgId` includes the plan.
  - `lib/messaging/resend.ts`: `sentToday` exported for monitoring.
- **Removed**: the unused IDA logo `server/assets/logo-mark.png`.

**Client**
- **Console**: new pages Activity, Users and Settings; the plan in organisation detail.
- **Workspace**:
  - routes `/o/:orgSlug/<page>`; `/admin/*` redirects; "Organization not found" for unknown or foreign slugs; cache dropped on any organisation change;
  - Organisation settings with Profile, Email and Workspace tabs;
  - the announcement banner;
  - the dashboard shows eligible voters and eligible voters not yet voted; results show position turnout and eligible / not voted;
  - Reports lists certified result records with each election's official results PDF.
- **Sign-in page**: shows the support email, and hides the registration link when registration is closed.
- **Fixes**:
  - Twenty icon names fell back to a dot, including sidebar and console icons; all are now mapped.
  - Long organisation names overflowed the workspace sidebar and the voter header; both now truncate.
- **IDA artwork**: the favicons, app icons, manifest, link-preview image and page metadata still showed the IDA logo or name; they are replaced with the neutral platform mark. The "I have voted" card's crest uses the organisation's logo, else a check mark.

**Bug found and fixed while building**: the activity series converted UTC timestamps through the database session's time zone, which would have put late-evening events on the wrong day.

**Tests**
- Server tsc ✅; fresh DB 17 migrations; no drift ✅; **`npm test` 212/212** ✅.
- Client typecheck and build ✅.
- **Browser click-through** (local demo data, Chrome, desktop 1366 px and phone 390 px):
  - every workspace page and every console page renders with no horizontal overflow and no console or network errors;
  - redirects, the unknown-organisation page, the sidebar links, the settings tabs, certified records, position turnout, announcement round trip, activity controls and user search work;
  - a voter went from the link to "vote recorded" on a phone.
  - 45 of 46 scripted steps pass. The remaining step is the script's own last click after the ballot had already been recorded, confirmed by screenshot.

**Known issues**
- Reloading a page while the first session refresh is still in flight can sign the person out: the refresh token rotates and the abandoned request's new cookie is lost. This existed before this change and is noted for a follow-up (a short grace period for the rotated token).
- `og:image` is relative; set an absolute URL on the deployed domain for link previews.

---

## 2026-12-01 — Email distribution through Resend, per organisation

**What & why**: Organisations that can send email should be able to email voting links. They can now use either the platform's Resend account, shown with the organisation's name, or their own Resend account and domain. Resend's free plan allows 100 emails a day, so daily limits are handled without failing voters or destroying links. Resend delivery events now update the send screen (D-027).

**Database** (migration `20261201000000_organization_email`, additive):
- `organization_email_settings` (RLS with the tenant policy; credentials encrypted);
- `distribution_recipients.notBefore`, with an index.

**Server**
- **Created**:
  - `lib/messaging/resend.ts`: the Resend client, with the User-Agent, idempotency keys, pacing, 429 retry, quota pause, capacity, and Svix webhook verification.
  - `lib/messaging/routing.ts`: per-organisation provider resolution.
  - `lib/secretBox.ts`.
  - `modules/organizations/emailSettings.{service,validation}.ts` (GET/PUT/test).
  - `modules/distribution/resendWebhook.ts`.
  - `tests/resend-email.test.ts` (10 tests against a local fake Resend).
- **Modified**:
  - `distribution.worker.ts`: resolves providers per organisation; checks capacity before creating links; passes an idempotency key per email; a quota error defers the voter instead of failing them; `notBefore` in the claim.
  - `distribution.service.ts`: organisation-aware channel checks; the preview includes the email sender and today's remaining allowance; retry clears `notBefore`.
  - `errorHints.ts`: Resend error codes in plain language.
  - `app.ts`: the raw body is kept for `/api/webhooks/*`.
  - `tenantContext.ts`: `runOutsideTenant` documents that Prisma queries must be awaited inside it.
  - `.env.example`: `RESEND_DAILY_LIMIT`, `RESEND_ACCOUNT_EMAIL_RESERVE`, `RESEND_WEBHOOK_SECRET`.
  - `security-gate.test.ts`: the new table is included in the data digest.

**Client**
- **Created**: `features/organization/EmailSettingsCard.tsx` (Organisation profile > Email): mode, sender name, reply-to; for an own account, the address, key, daily limit, webhook address and secret, with setup steps; "Send me a test".
- **Modified**: the send dialog shows who email comes from, and warns when a send needs more emails than are left today (the rest wait for the reset).

**Bugs found and fixed while building**
- The shared platform allowance was counted inside the organisation's RLS scope, so it saw only that organisation's sends and overstated what was left. It is now counted outside the scope (a single number).
- `runOutsideTenant(() => prisma…)` does not leave the scope, because Prisma queries run when awaited. The call site now awaits inside, and the trap is documented.

**Tests**
- Server tsc ✅; fresh DB 16 migrations; no drift ✅; **`npm test` 203/203** ✅. The security gate sweeps the new routes.
- The email tests pass twice in a row on a database already holding data.
- Client typecheck and build ✅.
- Original IDA repo unchanged (HEAD `33dee64`, clean tree, its own pre-existing stash).

**Known issues**
- No email has gone through a real Resend account yet: the tests use a local fake that follows Resend's documented behaviour.
- The local test database was recreated after the machine's temporary files were cleaned. The IDA-shaped legacy rehearsal data went with it, so this migration was checked on fresh databases only. It is additive: a new table, plus one nullable column and its index.
- Not clicked through in a browser.

---

## 2026-11-29 — Phases 4 & 5: email invitations, password reset delivery, approval emails

**What & why**: Members could only be added with a password typed by an administrator, who then had to pass it on. Registrants were never told their organisation's outcome. "Forgot password" created a reset token but never delivered it, and the web app had no reset page, so password reset did not work in production. All three now go through account emails (D-026).

**Database** (migration `20261129000000_member_invitations`, additive): `organization_invitations` holds the hash of the link secret, the role, the status, expiry and send count. It has a partial unique index for one pending invitation per person, plus RLS with the tenant policy (L3/L6). Rehearsal on IDA-shaped data: no existing table changed.

**Server**
- **Created**:
  - `lib/accountEmail.ts` (templates; HTML-escaped; links carry the secret after `#`);
  - `modules/organizations/invitations.service.ts` and `invitations.routes.ts`;
  - `tests/invitations.test.ts` (9 tests).
- **Modified**:
  - `lib/messaging`: EMAIL providers gain `sendEmail` (Resend; the dev log adapter logs only the masked address).
  - `auth`: forgot-password emails the link, without awaiting it and with an identical response either way. The account lookup is now case-insensitive.
  - `platform.service.ts`: emails owners on approval or rejection (best effort, audited as counts).
  - `security-gate.test.ts`: invitation fixtures for the record-id sweep; invitation secrets added to the leak search; the new table added to the data digest.

**Client**
- **Created**:
  - `features/auth/AccountPages.tsx`: Forgot password, Reset password and Accept invitation pages. Each reads the secret from the fragment and strips it immediately.
  - `features/members/InviteMemberModal.tsx`.
- **Modified**:
  - Members & committee: "Invite by email" (when email is set up), "Add with password" kept, and an invitations table with send-again and withdraw.
  - Sign-in page: a "Forgot your password?" link.

**Security implications**
- Nobody but the invitee ever holds their password or their link.
- An existing account can only be linked by its owner.
- Secrets never appear in a URL path, an API response, a log or the database.
- A wrong password on the invitation page does not sign out an unrelated session (403, not 401).

**Tests**
- Server tsc ✅; fresh DB 15 migrations; no drift ✅; **`npm test` 193/193** ✅ (including the security gate over the new routes).
- Client typecheck and build ✅.
- Original IDA repo unchanged ✅.

**Known issues**
- The new pages have not been clicked through in a browser, and no email has gone through a live Resend account.
- Sign-in itself still matches email case-sensitively, unlike every other lookup. This is a separate decision, because accounts that differ only by case would become ambiguous.
- In local development, invitation links cannot be followed (content is never logged); use "Add with password".

---

## 2026-11-28 — Dependency: zod 4 (clears the high-severity advisory)

**What & why**: zod < 4.6.6 has a high-severity advisory (memory exhaustion validating oversized collections; D-025). The fix is zod 4, a breaking release.

**Server**
- **Dependency**: `zod` ^3.22 → ^4.6.7. The schemas compiled unchanged; the validation middleware already used the v4-compatible `issues` API.
- **Created**:
  - `src/lib/validationMessages.ts`: plain-language messages that name the field, e.g. "Email is required." and "Max selections must be at least 1." instead of zod 4's "Invalid input: expected string, received undefined". Schema-written messages are kept.
  - `tests/validation-messages.test.ts` (3 tests, including through the running API).
- **Modified**: `middleware/validate.ts` loads the messages.

**Client**
- **Dependencies**: `zod` ^3.22 → ^4.6.7; `@hookform/resolvers` ^3.3 → ^5.9.2.
- **Created**: `lib/zodMessages.ts` (form messages without the field name, since the label is beside the input).
- **Modified**:
  - the position, new-election and election-settings forms are typed with separate input/output types (`z.coerce` input is `unknown` in zod 4);
  - `ZodIssueCode.custom` → `'custom'` (deprecated in v4).
- **Checked outside a browser**: the resolver coerces the year to a number, trims text, and returns the expected messages.

**Tests**
- Server tsc ✅; fresh DB 14 migrations; no drift ✅; **`npm test` 184/184** ✅.
- Client typecheck and build ✅.
- `npm audit --omit=dev`: zod advisory gone. Two moderates remain, both assessed in D-025 (uuid via exceljs, not reachable; react-router, mitigated in code).

**Known issues**: the forms have not been clicked through in a browser.

---

## 2026-11-28 — Phase 16: security gate

**What & why**: The brief asks for security to be proven, not assumed. Earlier phases each tested their own area. This adds a single gate that attacks **every route the server registers**, read from the router itself, so future routes are covered automatically. It also fills the gaps found in the checklist: expired links, untested rate limits, and server output.

**Server**
- **Created**:
  - `tests/routeInventory.ts`: lists every route from Express. It refuses to guess if it cannot read a mount path.
  - `tests/security-gate.test.ts` (10 tests):
    - inventory classification;
    - sweeps: no session; another organisation; B's election under A's path; B's record ids inside A's election (including related ids in create bodies); auditor on every write; owner on platform routes; platform staff on organisation routes. Each sweep also checks a digest of the victim's data;
    - a token search over every readable response (JSON/CSV/XLSX, all 12 report variants, platform pages) for every real minted token;
    - voting-link refusals (used, revoked, own expiry, past end, paused, closed, archived; none consumed, no ballot added);
    - server stdout/stderr searched for tokens across success and failure paths;
    - rate limits (sign-in, reset, voting links; forged `X-Forwarded-For` ignored).
- **Validated**: the gate fails when permission checks are disabled, and when tokens are logged unmasked. Both breaks were temporary and the files were restored byte-identical.
- **Modified**:
  - `rateLimiter.ts`: a doc comment that described the wrong limiter was moved.
  - `package-lock.json`: `npm audit fix` (semver-compatible; fixes `qs`).

**Client**
- **Created**: `lib/safePath.ts`.
- **Modified**: `LoginPage` and `OtpPage` redirect only to same-origin paths, whatever the router does (D-025).

**Findings**
- No isolation, permission or token-exposure failure was found by the sweeps. The checks that failed on the first run were test assumptions: a read-only `distribution/preview` POST, now documented in the allowlist, and a scan-count threshold.
- Token `expiresAt` is never set for new links. Expiry is governed by the election's state and schedule, which the gate proves; the column is still honoured for legacy rows.
- Dependency advisories (D-025):
  - zod 4 upgrade recommended as its own increment (high advisory, low exposure behind the 100 KB body cap);
  - uuid via exceljs: not reachable;
  - react-router: mitigated in code.

**Tests**
- Server tsc ✅; fresh DB 14 migrations; no drift ✅; **`npm test` 181/181** ✅.
- Client build ✅.

---

## 2026-11-28 — 2.4: tenant RLS policies (database-enforced isolation, layer L6)

**What & why**: Until now the app connected as the table owner, which bypasses row-level security. Organisation isolation therefore rested on application code (resolver, permissions, `where` clauses) plus foreign keys for writes. Now Postgres itself limits every query in an organisation route to that organisation. A future bug that forgets a `where` returns the caller's own rows, not another organisation's.

**Database** (migration `20261128000000_tenant_rls_policies`, additive; rehearsal on IDA-shaped data: no table changed):
- role `platform_app` (NOLOGIN, NOBYPASSRLS), with grants to it;
- `app_current_org()`;
- policies on all 21 tables (organisation-owned; election-owned through the election; organisations; accounts; sessions);
- `account_managed_by_org()` (SECURITY DEFINER, yes/no only).

**Server**
- **Created**:
  - `src/lib/tenantContext.ts` (AsyncLocalStorage scope: `runAsTenant`, `runOutsideTenant`);
  - `tests/tenant-rls.test.ts` (8 tests).
- **Modified**:
  - `src/lib/prisma.ts`: a query extension scopes single queries, interactive and batch transactions. The services needed no changes for this.
  - `org.middleware.ts`: `resolveOrganization` enters the scope after verifying membership.
  - `distribution.worker.ts`: explicitly runs outside any scope.
  - `members.service.ts`: the cross-organisation takeover guard now asks the database (`account_managed_by_org`). The old count of other organisations' memberships would silently see 0 under RLS; the test suite caught it.
  - `app.ts`: `/api/health/ready` returns 503 `TENANT_ROLE_UNAVAILABLE` if the DB user cannot switch role.

**Security implications**
- Isolation in organisation routes is now enforced at three independent levels: resolver/permissions, foreign keys for writes, and RLS for reads and writes.
- Fails closed: the role without an organisation sees nothing.
- The cross-organisation account-takeover rule is enforced by the database, not only the app.
- Residual risks (documented in TENANT_SECURITY §3):
  - cross-organisation paths (voter link flow, webhooks, console, worker) still use the owner connection;
  - `platform_app` can read account rows platform-wide (needed to link existing accounts by email).

**Tests**
- Server tsc ✅; fresh DB 14 migrations; no drift ✅; **`npm test` 171/171** ✅.
- Legacy rehearsal: original data byte-identical ✅.
- End-to-end runs against the built server:
  - distribution: 10/10 ✅ (campaign created in scope, sent by the worker outside it);
  - console: 29/29 ✅;
  - workspace: 18/18 up to the voter section ✅. The script's voter section and one page call use endpoints removed by design in Phase 7 (raw link issuing, messaging status), so the script needs updating.
- Original IDA repo unchanged ✅.

**Deployment note**: if the production app connects as a different database user from the one that runs migrations, run `GRANT platform_app TO <app user>` (D-024).

---

## 2026-11-28 — Organisation profile and logo

**What & why**: Organisations can now manage their own public face: name, description, contacts, time zone and a logo. The logo replaces the neutral mark on voter screens, in the admin workspace and on the results, participation and audit PDFs. Before this, organisations had no way to show their own branding.

**Database**: no migration (`organizations.logoUrl` already existed).

**Server**
- **Modified**:
  - `lib/storage.ts`:
    - a small storage backend interface (Supabase in production, in-memory in tests);
    - image type detected from the file's bytes (PNG/JPEG/WEBP), never from the name or the browser's claim, so an SVG or HTML file renamed `.png` is refused;
    - `orgs/{orgId}/logo.{ext}` with the previous logo removed and a cache-busting version;
    - candidate photos now use the detected type too.
  - `org.routes.ts`: `POST /api/orgs/:orgId/logo` (≤ 2 MB) and `DELETE /api/orgs/:orgId/logo`. Both need `org.settings.manage` in that organisation and write audit rows `ORGANIZATION_LOGO_UPDATED` / `ORGANIZATION_LOGO_REMOVED`.
  - `errorHandler.ts`: storage not configured → 503 with a clear message; not an image → 400.
  - `results.pdf.ts`, `report.pdf.ts`, `report.controller.ts`: the organisation's logo (when set) is drawn in the report header; the bundled IDA logo is no longer used anywhere.
- **Created**: `tests/org-logo.test.ts` (5 tests: upload and where it appears, type/size rules, permissions and cross-organisation 404, 503 without storage, PDF embedding).

**Client**
- **Created**:
  - `pages/admin/OrganizationPage.tsx` (`/admin/organization`, nav "Organisation profile"): logo upload/replace/remove with a preview, and an editable details form (time zone picker, calling code). Read-only for members without `org.settings.manage`.
  - `features/organization/organizationApi.ts`.
- **Modified**: `AuthContext` gains `refreshUser()` so a new name or logo shows in the workspace chrome straight away.

**Security implications**
- Uploads are limited to people who manage the organisation's settings, and only for their own organisation (another organisation's id → 404).
- Content sniffing blocks scriptable formats (SVG/HTML) in the public bucket.
- Logos are public-read by design: they are published branding, like candidate photos.

**Tests**
- Server tsc ✅; fresh DB 13 migrations; no drift ✅; **`npm test` 163/163** ✅.
- Client build ✅.

**Known issues**
- Not tried against a live Supabase bucket or clicked through in a browser.
- Existing PDFs are not regenerated; new downloads use the new logo.

---

## 2026-11-27 — Phase 8: optional phone verification (OTP)

**What & why**: An election can require voters to confirm the phone number on the voter roll before the ballot opens. Someone who obtains a voter's link (a forwarded message, a shared phone) then still cannot vote. It is a per-election setting; elections without it behave exactly as before.

**Database** (migration `20261127000000_voter_otp`, additive): `otp_challenges` has one row per voting link, holding the current code as an HMAC (never the code), its expiry, the attempt count and the send budget; RLS on. Rehearsal on IDA-shaped data: no existing table changed.

**Server**
- **Created**:
  - `src/modules/voting/otp.service.ts`:
    - the code is 6 digits from `crypto.randomInt`, HMAC-SHA256 under an HKDF-derived key, expires in 5 min, allows 5 wrong attempts (counted atomically, so parallel guesses cannot exceed the limit), then needs a new code, and works once;
    - resends have a 30 s cooldown and a cap of 5 per link per day;
    - the code goes only to the phone on the voter roll;
    - success returns a 30-min grant (JWT under a separate HKDF-derived key, bound to the link and the election);
    - `assertBallotAccess` makes ballot and cast require the link **and** the grant;
    - audit rows `OTP_SENT`, `OTP_VERIFIED`, `OTP_VERIFY_FAILED`, `OTP_SEND_FAILED`, `OTP_SEND_LIMIT_REACHED` hold no code and nothing about the ballot.
  - `tests/otp.test.ts` (9 tests).
- **Modified**:
  - `electionSettings.ts`: `otpMode` OFF/SMS;
  - `election.service.ts`: OTP can be switched on only with an SMS provider, and is frozen after the first ballot;
  - `voting.service.ts`: grant checked on ballot and cast;
  - `voting.routes.ts`: `POST /api/voting/otp/:token/send|verify`;
  - `rateLimiter.ts`: per-IP OTP limits (send 20 and verify 60 per 15 min);
  - `messaging/index.ts`: `sendText` on providers (Twilio SMS; the dev logger never prints the text);
  - `sms.ts`: `sendSmsText`;
  - `voter.service.ts`: resolve returns `otpRequired` and the masked registered phone;
  - `errorHandler.ts`: `AppError.code` (machine-readable reasons such as `OTP_REQUIRED`).
  - Config tests updated for the new setting.

**Client**
- **Created**: `pages/voter/OtpPage.tsx` (`/vote/otp`): sends the first code automatically, shows the masked number, takes the 6-digit code (one-time-code autofill), offers resend with a countdown, says the number can't be changed there, then opens the ballot.
- **Modified**:
  - `apiClient.ts`: per-request headers; error codes on `ApiError`;
  - the voting session stores the grant;
  - session setters made functional (fixes a latent stale-state bug where two consecutive updates could lose one);
  - Verify and Review pages send the grant, and an expired grant returns the voter to the phone step with their choices kept;
  - Settings card: "Ask voters to confirm their phone", disabled when SMS is not set up.

**Security implications**
- The link alone no longer opens the ballot in an OTP election, and a correct code alone can't vote: the grant is bound to one link.
- An expired, forged, or session-key-signed grant, or one for another election, is refused, and a ballot grant cannot be used as an admin session.
- Codes are not recoverable from a database copy (keyed hash), are not logged, and are not audited.
- Verification does not consume the link or change who has voted.
- Brute force is limited per code (5 tries), per link (5 sends/day, 30 s cooldown) and per IP.

**Tests**
- Server tsc ✅; fresh DB 13 migrations; drift ✅; **`npm test` 158/158** ✅.
- Client build ✅.

**Known issues**
- Voters with no phone on the roll cannot vote in an OTP election. This is by design, and the Settings text says so, but there is no count of affected voters yet.
- SMS delivery is untested against a live provider.
- Not clicked through in a browser.

---

## 2026-11-26 — Phase 7: secure voter-link distribution

**What & why**: Organisations send voting links without anyone, including their own admins, ever seeing a link.
- The platform creates each voter's link at the moment it sends it, hands it only to the SMS/WhatsApp/email provider, and stores only its hash.
- Admins choose who and how, and follow per-voter, per-channel delivery.
- The missing delivery-status webhook (baseline G3) now exists and is signature-verified.
- Closes baseline G2 (five ways to retrieve raw links).

**Removed** (each was a way to get a raw link):
- `GET …/voters/:id/token/link`, `GET …/voters/export/links`, `GET …/voters/whatsapp-queue`;
- `POST …/voters/:id/token/issue` and `/token/replace` (they returned links);
- `POST …/voters/:id/sms`, `/whatsapp`, `/sent-from-my-phone`; `GET …/voters/messaging-status`;
- the client's Copy message, Open in my SMS, WhatsApp queue and Download links;
- `src/lib/crypto.ts` (reversible link encryption).

Revoking a link stays.

**Database** (migration `20261126000000_voter_distribution`, additive):
- `distribution_campaigns` and `distribution_recipients`, with composite FKs: a recipient is tied to its campaign's election and to a voter on that roll; unique per campaign and voter; RLS on.
- `message_logs.provider` and `recipientId`.
- `voting_tokens.tokenEncrypted` made nullable and **no longer written or read**. Existing values are not touched by the migration. `scripts/purge-recoverable-tokens.ts` (dry run by default; `--confirm-irreversible-purge` erases; audited) clears them.
- Rehearsal on IDA-shaped data: the migration changed no data in any of the 18 tables. The purge then erased 5 copies, and all 5 tokens kept their hashes.

**Server: created**
- `src/lib/messaging/index.ts`:
  - `MessagingProvider` interface; adapters Twilio SMS, Twilio WhatsApp, Resend email (HTTPS, no new dependency), a dev log adapter (masked destination, never content; non-production only, `MESSAGING_DEV_LOG`), and a test override;
  - masking (`maskPhone`, `maskEmail`), `scrub` (removes links from provider errors, longest secret first);
  - email subject/text/HTML.
- `src/modules/distribution/`:
  - `distribution.service.ts`: audiences NOT_SENT / NOT_VOTED (reminder) / SELECTED; per-voter eligibility with reasons; voters already queued in another send are skipped; preview, create, list, detail (masked), retry failed, cancel;
  - `distribution.worker.ts`: claims with SKIP LOCKED; re-checks eligibility at send time; rotates the credential under the voter lock (hash-only); one message per channel; voids the new link if no channel accepted it; reclaims stale claims after 10 min; in-process interval worker;
  - `distribution.routes.ts`: election-scoped API plus `POST /api/webhooks/twilio/status` (X-Twilio-Signature over `PUBLIC_SERVER_URL`; updates message status and recipient delivery);
  - `errorHints.ts` (moved from the voter service).
- `scripts/purge-recoverable-tokens.ts`.
- `tests/distribution.test.ts` (12 tests).

**Server: modified**
- `voter.service.ts`: link-revealing functions removed; `rotateCredential` added for the worker; issue/replace kept as internal helpers (tests and worker, no route); tokens created hash-only.
- `voter.controller/routes`: as listed above.
- `sms.ts`, `whatsapp.ts`: status callback moved to `/api/webhooks/twilio/status`; reminder wording.
- `app.ts`: webhook mount; worker start.
- `org.routes.ts`: `/distribution`.
- `seed-demo.ts`: hash-only.
- `.env.example`, `render.yaml`: email and dev-log settings.
- Tests: access-control (removed-endpoint tests replaced by a revoke test), tenant-isolation (distribution endpoints in the cross-tenant lists), whatsapp (callback URL).

**Client**
- **Created**:
  - `features/distribution/{distributionApi.ts, SendLinksModal.tsx}`: who and how, a live preview with skip reasons, and no field for links anywhere;
  - `pages/admin/DistributionPage.tsx`: channel status, sends with live progress (sent, delivered, failed, skipped, waiting), a per-voter drawer with masked contacts and per-channel statuses, retry failed, stop. "Send voting links" in the navigation.
- **Modified**:
  - Voters page: a single "Send link" / "Send again" per voter, through distribution; "Download links" removed;
  - voters API/hooks/types trimmed;
  - `inviteMessage.ts` reduced to a time formatter;
  - `WhatsappQueueModal.tsx` deleted.

**Security implications**
- No API response, export, report, audit row, message log, campaign or recipient row holds a token or a link. The tests capture every link actually sent and search all of them.
- A link exists only in the worker's memory between creation and hand-off to the provider.
- An undelivered link is voided immediately.
- Resends and reminders rotate the link, leaving one live link per voter (unique index).
- Reminders go only to eligible non-voters.
- Retries are idempotent per campaign and voter.
- Provider errors are scrubbed.
- Contacts are masked in every admin view.
- Distribution is org- and election-scoped (404 across tenants) and permission-gated (auditors read-only).
- Refused on locked or closed elections, and re-checked at send time.

**Tests**
- Server tsc ✅; fresh DB 12 migrations; drift ✅; **`npm test` 149/149** ✅.
- Client build ✅. The built client bundle references none of the removed endpoints.
- **End-to-end** against the built server, using the in-process worker and the dev log adapter: a 39-voter send over SMS and email completed by itself, with 78 messages logged with masked destinations; the server log contains no link; the old export returns 404; the webhook refuses unconfigured calls.

**Known issues / not yet**
- Untested against live providers: Twilio paths are the same code IDA used; Resend is new and not yet tried with a real key.
- No Resend webhook, so email delivery is "sent", never "delivered".
- No Meta WhatsApp Cloud API adapter and no Termii SMS adapter yet (D-009 lists them).
- Not clicked through in a browser.

---

## 2026-11-25 — Phase 9: secret-ballot elections

**What & why**: Organisations can run secret-ballot elections, and new elections are secret by default. In a secret election nothing stored can tie a voter to a choice: not a column, not a timestamp, and not the database's own transaction ids (D-022). IDA's existing elections are marked OPEN, which is what they always were.

**Database** (migration `20261125000000_secret_ballot`, additive)
- `votes.voterId` is now nullable.
- New table `pending_ballots` (the ballot box): sealed payload only; no voter, no timestamp; RLS on.
- Trigger `votes_enforce_secret_ballot`: the DB refuses a vote naming its voter in a SECRET election.
- Legacy elections get `ballotSecrecy: OPEN`.
- No existing value changed. Rehearsal on IDA-shaped data: only the elections' settings gained the key, and all 5 legacy votes keep their voter.

**Server**
- **Created**: `src/lib/ballotBox.ts`:
  - ballots sealed with AES-256-GCM under a key derived (HKDF) from `TOKEN_ENCRYPTION_KEY`;
  - `enqueueBallot` runs in the voter's transaction;
  - `countPendingBallots` runs in a separate transaction: a batch of at least 5 (SKIP LOCKED), or a flush of everything at close (blocking FOR UPDATE). It shuffles ballots and vote rows, writes them with `voterId NULL` and one batch time, updates tallies, and deletes the box rows;
  - `countIfBatchReady` runs after each secret cast and never fails the voter.
- **Modified**:
  - `analytics.service.ts`:
    - tallies split into `recordBallotParticipation` (cast time) and `recordBallotChoices` (count time; set-based, deadlock-safe);
    - `ballotSecrecy` and `pendingBallots` added to analytics;
    - reconciliation is secret-aware.
  - `voting.service.ts`:
    - the secret cast path consumes the token, enqueues the sealed ballot and records participation, atomically;
    - the `VOTE_CAST` audit row carries no receipt and no positions count;
    - vote records return 409 for secret elections;
    - receipts confirm and count a ballot without a voter, time or link history;
    - ballot responses include the mode.
  - `election.service.ts`: new elections are SECRET; the mode is frozen after the first ballot; close flushes the box before certifying. `lib/election.ts`: the same for scheduled closes.
  - `electionSettings.ts`: `ballotSecrecy` (a stored election without it reads as OPEN).
  - Election list includes the mode.

**Client**
- "What voters see" gains Secret / Open ballot, with the consequences explained.
- Navigation: "Vote records" for open ballots, "Receipt check" for secret ones.
- The secret Vote Records page shows only the receipt check.
- The receipt checker's secret result shows no voter, and the "show choices" button is hidden (it would let a voter prove their vote to a coercer).
- `SecretBallotNotice` on Dashboard and Results explains batched counting and the pending count.
- The voter review page tells voters their ballot is stored without their name.

**Security implications**: see D-022, including the residual risks it lists.

**Tests**
- Server tsc ✅; fresh DB 11 migrations; drift ✅; **`npm test` 139/139** ✅.
- New `secret-ballot.test.ts` (10 tests), covering:
  - defaults;
  - batching at 5 and flush at close with correct totals, abstentions and a certified snapshot;
  - **no voterId; no vote shares a transaction id (`xmin`) with any consumed token; one batch time that matches no token-use time; no tally timestamp matches a voter's moment**;
  - the box holds no readable receipt or choice;
  - the audit trail has no receipt;
  - vote records 409 and receipts reveal nobody;
  - the DB trigger refuses identified votes;
  - the mode frozen after the first ballot;
  - double voting still refused;
  - open mode unchanged;
  - a 30-voter concurrent burst with a mid-burst close, where every accepted ballot is counted exactly once (stable across 3 runs).
- Client build ✅.

**Known issues**: listed under D-022 residual risks. The UI has not been clicked through in a browser.

---

## 2026-11-24 — Phase 6: configurable election management

**What & why**: Elections are configured per organisation instead of being shaped around IDA:
- each election's receipt prefix, voter-ID label, voter grouping field and voter instructions are settings;
- every date shown to voters, admins, SMS/WhatsApp recipients and PDF readers uses the organisation's time zone;
- organisation names replace the hardcoded IDA identity on voter screens, messages, PDFs and the "I have voted" card;
- elections can be listed and duplicated.

Ballot secrecy, OTP and distribution channels are **not** settings yet, on purpose: each arrives with the phase that enforces it (D-021).

**Database**: data-only migration `20261124000000_election_settings`. It fills `elections.settings` for the legacy organisation's elections with exactly IDA's previous behaviour: prefix `IDA`, "Membership number", grouping "Ward". No schema change. Other organisations' elections read application defaults.

**Server**
- **Created**:
  - `src/lib/electionSettings.ts`: typed schema, tolerant reader, patch schema, default prefix from the organisation name's initials;
  - `src/lib/locale.ts`: `formatInZone`, `zoneName`, `formatCount`;
  - `tests/election-config.test.ts`: 7 tests.
- **Modified**:
  - `voteReference.ts`: prefix parameter.
  - `voting.service.ts`:
    - receipt uses the election prefix;
    - "not open yet" uses the organisation's time zone;
    - ballot returns the organisation and instructions.
  - `voter.service.ts`:
    - the validated token carries the organisation;
    - resolve returns the organisation, instructions and ID label;
    - invites use the organisation name, short code and time zone.
  - `voter.import.ts`: the election's own labels are accepted as CSV/XLSX headers.
  - `election.service/controller/routes/validation`:
    - settings in PATCH (validated, merged; prefix frozen after the first ballot with its own message);
    - default settings on create;
    - `POST …/duplicate`: same organisation only; copies ballot, settings and optionally the roll as fresh voters; never links, votes, tallies or audit history; candidate photos copied when storage is configured; audited `ELECTION_DUPLICATED`.
  - `storage.ts`: `storageConfigured`, `copyCandidatePhoto`.
  - `sms.ts`, `whatsapp.ts`: organisation name, short code, time zone.
  - `report.controller.ts`, `report.pdf.ts`, `results.pdf.ts`: organisation name and time zone threaded through **each document's data**, not module state, because renders run concurrently.
  - `org.service.ts`: membership summary includes the time zone.
  - Tests updated: `sms`, `whatsapp`, `voting-schedule`, `receipts`, `results-pdf`.

**Client**
- **Created**:
  - `features/elections/ElectionSettingsCard.tsx` ("What voters see" on Settings);
  - `pages/admin/ElectionsPage.tsx` (all elections, open, duplicate, new; "All elections" in the navigation).
- **Modified**:
  - election and voter types;
  - `useElectionSettings`, `useDuplicateElection`;
  - voter form, import help and voters table use the configured labels (the grouping column is hidden when off);
  - receipt checker uses the election prefix and organisation time;
  - invite messages ("copy message", "open in my SMS", WhatsApp queue) use the organisation name and time zone;
  - voter screens (shell, footer, welcome, verify incl. instructions, token error, link-required, success, voted card) show the organisation from the resolved session, with neutral wording before a link is opened.

**Security implications**
- Duplication is organisation-scoped: a foreign election returns 404, and auditors get 403.
- Duplicated voters have no credentials.
- The settings patch is strict (unknown keys rejected) and limited to `election.edit`.
- The receipt prefix cannot change once receipts exist, so old receipts stay verifiable.

**Tests**
- Server tsc ✅; fresh DB: 10 migrations; drift ✅; **`npm test` 129/129** ✅ (117 + 12 new or extended).
- Client `tsc -b` + build ✅.
- Legacy rehearsal: after the new migration only `elections` changed (settings filled as described); all 16 other tables byte-identical.

**Known issues**
- Not clicked through in a browser.
- The schedule fields on Settings still take times in the admin device's time zone (as before, with the zone shown). Converting them to the organisation's zone is a small follow-up.
- Platform/IDA wording remains only in code comments and internal storage keys.

---

## 2026-11-23 — Phase 3 (platform console) + Phase 4 (organisation self-registration)

**What & why**: Platform staff can now run the platform from a UI. They see an overview with an approval queue and system health, a list of organisations with details and status actions, staff management, and a platform audit trail. Organisations can register themselves. Before this, a second organisation could only be created by calling the API by hand.

**Server: created**
- `src/modules/platform/platform.console.ts`, providing:
  - `getOverview` (counts only),
  - `getOrganizationDetail` (profile, counts, owners' contacts, platform history),
  - `listPlatformStaff` / `setPlatformRole` (existing accounts only; no self-change; at least one super admin always kept, checked under a row lock),
  - `listPlatformAudit` (platform-level events plus organisation lifecycle; no organisation internals; voter names never shown),
  - `getHealth` (configured or not, never secret values).
- `src/modules/registration/registration.routes.ts`: `GET /api/public/registration`, `POST /api/public/organizations/register`. It is:
  - always PENDING_APPROVAL;
  - limited to 5 per hour per IP;
  - switchable with `PUBLIC_REGISTRATION_ENABLED` (checked before the limiter);
  - an existing account can be used only with its current password (D-020).
- `tests/platform-console.test.ts`: 9 tests.

**Server: modified**: `platform.routes.ts` (overview, health, org detail, staff, audit), `app.ts` (`/api/public`), `.env.example`, `render.yaml`, `package.json` (test list).

**Client: created**
- `layouts/PlatformLayout.tsx` (separate dark console shell; staff-only).
- `pages/platform/{PlatformOverviewPage, PlatformOrganizationsPage, PlatformStaffPage, PlatformAuditPage}.tsx`:
  - the organisations page has status tabs, search, a detail drawer, approve/reject/suspend/reactivate/archive with a required reason, and a New organization form with automatic identifier;
- `pages/RegisterOrganizationPage.tsx`;
- `features/platform/{platformApi.ts, useStatusAction.tsx}`.

**Client: modified**
- `router.tsx` (`/platform/*`, `/register`);
- `AuthContext` (`login` returns the profile);
- `LoginPage`: platform staff with no organisation land on `/platform`; "Register your organization" link; forgot-password hint updated;
- `AdminLayout`: Platform console link for staff.

**Database changes**: none.

**Security implications**
- Console endpoints are gated by platform permissions:
  - support staff can view the overview and organisations, but not the audit trail or staff;
  - only super admins manage staff;
  - platform admins cannot mint super admins.
- The console shows counts, contacts and platform history only. Tests assert that voter names, candidates and internal members never appear.
- Public registration cannot attach someone else's account, and it cannot grant platform roles. It is rate-limited and can be switched off.

**Tests**
- Server tsc ✅; `npm test` **117/117** ✅ (108 + 9 new).
- Client `tsc -b` + build ✅.
- **Console end-to-end** against the rebuilt server: **29/29**. A school registers itself, its owner is blocked while pending, the platform admin lands on the console, sees the school in the queue and approves it, and still cannot open the school's workspace. The owner creates an election. The platform creates a church, suspends it (a reason is required) and reactivates it. Staff are granted and revoked, and the audit trail and health check are as expected.

**Known issues**
- The console was verified by type-check, build and the API end-to-end run, **not clicked through in a browser**.
- The last-super-admin guard is implemented under a row lock but not exercised by a test: the shared test database always holds other super admins.
- No email notifications for "approved/rejected" yet (needs the email adapter).

---

## 2026-11-23 — Phases 2.2 + 2.3: memberships, permissions, organisation-scoped API

**What & why**: Replaced the single global "current election" and the global role hierarchy with organisation memberships, a permission matrix and organisation-scoped routes. The platform can now hold several organisations that cannot see or touch each other. It is also enforced over HTTP, not only in the DB (2.1). The admin UI was moved to the scoped API in the same step so the project stays runnable.

**Database** (migration `20261123000000_identity_memberships`, additive)
- New enums `PlatformRole`, `OrgRole`, `MembershipStatus`.
- New table `organization_memberships` (unique user+org, RLS enabled).
- `users.platformRole` added. `users.role` kept as-is (Prisma name `legacyRole`, now nullable, read-only history).
- `audit_logs.actorRole` converted enum → text **in place**. Prisma's generated `DROP COLUMN` was rejected because it would have erased every audit row's role.
- Legacy users are copied into memberships of the legacy org: SUPER_ADMIN → ORG_OWNER, ELECTION_COMMITTEE → COMMITTEE_MEMBER, ADMIN → ELECTION_OFFICER. Deactivated accounts become SUSPENDED memberships. **Nobody** is made platform staff by the migration.

**Server: files created**
- `src/lib/permissions.ts`: org and platform permission matrices, plus `canManageRole`.
- `src/modules/organizations/org.middleware.ts`: `resolveOrganization` (through the caller's membership only), `requireActiveOrganization`, `requireOrgPermission`, `resolveElection` (`WHERE organizationId`).
- `src/modules/organizations/{org.routes, org.service, org.validation, members.service, members.validation}.ts`: profile, settings, members.
- `src/modules/platform/{platform.routes, platform.service, platform.validation}.ts`: list, create and status-change organisations (counts only, never election data).

**Server: files modified**
- `app.ts`: new `/api/orgs`, `/api/platform`; public voter routers; JSON 404.
- `lib/{jwt, actor, audit, election, organization}.ts`:
  - JWT is identity-only.
  - The actor role is the membership role.
  - Audit rows default to the request's organisation.
  - `getCurrentElection()` and the 2.1 shim are **removed**.
- `middleware/auth.middleware.ts`: platform permission guard.
- `types/express.d.ts`: `req.organization`, `req.membership`, `req.election`.
- Every module's routes, controllers and services:
  - routes use permissions;
  - controllers use `req.election`;
  - the election service takes an explicit election and gains list and create;
  - audit is scoped by election or organisation;
  - receipts are scoped to one election (fixes G5);
  - voting is refused for inactive organisations;
  - auth returns the profile with memberships, plus a new `/auth/me`.
- `prisma/seed.ts`: first-bootstrap-only platform super admin (D-016).
- `prisma/seed-demo.ts`: generic demo organisation instead of IDA data.
- `.env.example`, `render.yaml`: stale `DEFAULT_ELECTION_TITLE` removed; seed semantics documented.

**Server: files deleted**: `src/modules/users/*` (global admin accounts). Replaced by organisation members and, later, platform users.

**Client**
- **Created**:
  - `lib/workspace.ts` (scoped path builder plus a remembered choice);
  - `features/workspace/{WorkspaceContext, CreateElectionModal}.tsx`;
  - `features/members/{membersApi.ts, MemberModals.tsx}`;
  - `pages/admin/MembersPage.tsx`.
- **Modified**:
  - every admin API module now uses scoped paths;
  - `AdminLayout` gets an organisation/election switcher, permission-filtered navigation, the org role label and the org name;
  - Dashboard, Settings, VoteRecords, LockBanner use permissions instead of role names;
  - auth types; router (`/admin/members`, with `/admin/users` redirecting);
  - neutral `Brand`; login page no longer IDA-branded.
- **Deleted**: `features/users/*`, `pages/admin/UsersPage.tsx`.
- **Unchanged**: the whole voter flow (same public endpoints).

**Security implications**
- Cross-tenant access over HTTP returns 404 for every resource type (D-017).
- Platform roles carry no organisation access.
- An org admin cannot escalate to owner, by self-change or by adding a new owner.
- Org admins can't change shared accounts, and cross-org password-reset takeover is blocked (D-018).
- The last owner is protected under concurrency.
- Suspension freezes the workspace and voting.
- Changing env vars no longer mints super admins (D-016).

**Tests performed**
- Fresh DB: 9 migrations ✅; drift ✅; server tsc ✅; **`npm test` 108/108 ✅**.
- New tests: `tenant-isolation.test.ts` (12 tests, hundreds of cross-tenant assertions) and a rewritten `access-control.test.ts` (27 tests: every original assertion translated to org roles, plus member-management rules, owner race, takeover prevention).
- `reports-and-privacy` and `election-integrity` moved to their own test orgs, assertions unchanged.
- Client `tsc -b` + `vite build` ✅.
- **Legacy rehearsal** (baseline schema at `33dee64` → synthetic IDA-shaped data → both migrations):
  - all 15 original tables byte-identical;
  - memberships mapped exactly as above, deactivated account → SUSPENDED;
  - `actorRole` values preserved;
  - zero platform staff created.
  - The seed then granted platform super admin once, was idempotent on rerun, and refused a second email.
- **End-to-end smoke** against the rebuilt server (`dist/`), with the real seed + demo data and a real password login. **25/25 checks**: profile, every admin page's data, PDF report, election creation, platform list, then a real voter flow (resolve → ballot → cast → receipt verified; double vote refused with 410).

**Not done in this step / known issues**
- The UI was not clicked through in a browser; it was verified by build, type-check and the API smoke.
- Tenant RLS policies (2.4) are deferred, with reasons in D-019.
- Voter screens still show IDA wording until Phase 12c.
- Link-revealing endpoints remain until Phase 7.

---

## 2026-11-22 — Phase 2.1: data-layer tenancy

**What & why**: Introduced organisations as the tenancy root, and made the database itself refuse any row whose organisation disagrees with its election's. Every later phase depends on this. It also closes the baseline schema integrity gaps (G7) and blocks the Supabase Data API (G6). Behaviour visible to users is unchanged.

**Files created**
- `server/prisma/migrations/20261122000000_organization_tenancy/migration.sql`: organisations table and enums; legacy organisation creation and backfill; nullable → backfill → NOT NULL; composite FKs; audit trigger; RLS enable loop.
- `server/src/lib/organization.ts`: `LEGACY_ORGANIZATION_ID`, transitional `getLegacyOrganizationId()` (marked `TEMPORARY(platform-2.3)`), `organizationIdOfElection()`.
- `server/tests/tenancy-foundation.test.ts`: 11 DB-level tenancy and integrity tests.

**Files modified**
- `server/prisma/schema.prisma`: `Organization`, `OrganizationStatus`, `OrganizationType`; `organizationId` and composite relations on Election, Position, Candidate, Voter, VotingToken, Vote, MessageLog; nullable `organizationId` on AuditLog; new unique targets and indexes.
- `server/src/lib/election.ts`: an auto-created bootstrap election goes into the legacy org.
- `server/src/modules/{positions/position.service, candidates/candidate.service, voters/voter.service, voters/voter.import, voting/voting.service}.ts`: every create copies `organizationId` from its parent row (election, voter or token). `castVote` gains one field; its transaction logic is unchanged.
- `server/tests/{access-control, election-integrity, reports-and-privacy}.test.ts`: fixtures supply `organizationId` (one-line additions; no assertion changed).
- `server/prisma/seed-demo.ts`: demo data goes into the legacy org.
- `server/package.json`: test script includes the new suite.

**Database changes**: one additive migration. New `organizations` table. `organizationId` added to 8 tables (NOT NULL on 7; nullable on `audit_logs`). 11 single-column FKs replaced by composite FKs. 4 new unique indexes and 8 new indexes. Trigger `audit_logs_set_organization`. RLS enabled on all 17 tables (no policies). No column dropped, no row deleted.

**Security implications**
- Positive: cross-tenant inconsistency is impossible at the DB level; vote/candidate/position mismatches are impossible at the DB level; Supabase `anon`/`authenticated` roles can read nothing.
- Unchanged: the API is still single-tenant. **Do not onboard a second organisation before Phases 2.2 and 2.3.**

**Tests performed**
- Fresh DB: `migrate deploy` ✅; drift check (`migrate diff --exit-code`) ✅ no difference; `npm test` ✅ **87/87** (76 baseline + 11 new); server `tsc` ✅; server build ✅; client build ✅.
- **Legacy-data rehearsal**:
  1. Built a DB from the 7 baseline migrations only, as they exist at IDA commit `33dee64`.
  2. Loaded synthetic IDA-shaped data: 2 elections (one closed and certified), positions, candidates, 5 voters, 5 tokens including a replacement chain, 5 votes, message logs, audit rows with and without an election, tallies, and a snapshot.
  3. Fingerprinted every table (row count + md5 of every original column), applied the new migration, and fingerprinted again.
  - **Result: all 15 tables byte-identical on original columns**. All org-owned rows went to exactly one legacy org (Africa/Lagos, +234).
  - Application smoke test on the migrated DB: current election resolves; certified results are read from the snapshot; a new voter and its audit row inherit the org.

**Known issues**: see `PROGRESS.md` → Known issues.

---

## 2026-11-22 — Phase 0/1: project protection, baseline audit, documentation

**What & why**: Created an isolated platform copy and recorded a verified baseline before any architectural change.

**Actions**
- Inspected the IDA repo: clean, in sync with origin, all branches merged, 1 stash left untouched, `server/.env` not read and not copied.
- `git clone --no-hardlinks` into `Desktop/voting/Election-Platform`; **removed `origin`**; work on branch `platform/foundation`. `main` mirrors IDA `33dee64`.
- Fingerprinted the original (HEAD, status, stash, branches, index hash) before and after: identical.
- Baseline on the untouched clone: server tsc ✅, client build ✅, migrations ✅, drift ✅, tests **76/76** ✅.

**Files created**: `docs/BASELINE_AUDIT.md`, `docs/IMPLEMENTATION_ROADMAP.md`, `docs/DECISIONS.md`, `docs/ARCHITECTURE.md`, `docs/TENANT_SECURITY.md`, `docs/CHANGELOG.md`, `docs/PROGRESS.md`.

**Files modified (decoupling from IDA infrastructure, D-015)**
- `.github/workflows/keep-awake.yml`: schedule disabled; **no default URL** (previously pinged IDA production every 5 min); runs only if the `KEEP_AWAKE_URL` repo variable is set.
- `.github/workflows/keep-alive.yml`: **deleted** (duplicate, hardcoded to IDA production).
- `server/render.yaml`: service renamed `ida-voting-server` → `election-platform-server`.
- `server/package.json`, `client/package.json` and both lockfiles' root entries: package names `election-platform-server` / `election-platform-client`.

**Database changes**: none. **Security implications**: removes the risk of the platform's CI pinging, or Render adopting, IDA production resources. **Tests**: baseline as above.
