# Progress — Election Management Platform

_Last updated: 2026-12-03_

## Overall
**Multi-tenant core in place.** Several organisations can now coexist. Isolation is enforced by the database (composite FKs, RLS against the Supabase Data API) and by the API (membership-resolved routes and a permission matrix), and it is proven by a dedicated cross-tenant test suite.

The admin UI works per organisation and per election. Platform staff have a **console**: overview, approval queue, organisations, staff, audit and health. Organisations can **register themselves** and go live once approved.

Elections are now configurable per organisation, and the IDA identity is gone from everything users see.

Secret-ballot elections are available and the default for new elections.

Voting links are sent by the platform itself and never shown to anyone.

Elections can require voters to confirm their phone before voting.

Rough completion against the full brief: about 88%.

## Completed
| Phase | Result |
|---|---|
| 0 Protect original | Isolated clone, no remote, original verified unchanged (re-checked 2026-11-23) |
| 1 Baseline audit | `BASELINE_AUDIT.md`; baseline 76/76 tests |
| 2.1 Data-layer tenancy | Organisations, composite tenant FKs, audit trigger, RLS on all tables |
| 2.2 Identity & roles | Platform roles, org memberships, permission matrix, legacy role mapping, safe bootstrap seed |
| 2.3 Scoped API + UI | `/api/orgs/:orgId/...`, `/api/platform/...`, global "current election" removed, workspace switcher, Members & committee page |
| 3 Platform console | Overview + approval queue + health, organisations (detail, status actions, create), staff roles, platform audit, settings, users, activity and messaging monitoring, billing placeholders (D-028) |
| 4 Registration (core) | Public `/register` → pending → approval → workspace |
| 6 Configurable elections | Settings, org time zone and name everywhere, elections page, duplication |
| 9 Secret ballot | Sealed ballot box + batch counting; nothing stored links voter to choice; open mode unchanged |
| 7 Secure distribution | Hash-only links minted at send time; SMS/WhatsApp/email adapters; campaigns, retries, reminders; signed delivery webhook |
| 8 Phone OTP | Optional per election; keyed-hash codes; limits; link-bound grant |
| 2.4 Tenant RLS | `platform_app` role + per-table policies; org routes scoped per transaction; fails closed |
| 16 Security gate | Every route swept by every kind of outsider; token search over responses and logs; link expiry; rate limits; dependency audit |
| 4/5 Invitations & account emails | Email invitations (hash-only, own password), password reset delivered, approval/rejection emails |
| 7+ Email per organisation | Platform or own Resend account; daily limits without failing voters; Resend delivery webhook |
| 4/10 Organisation profile | Editable profile; logo upload (type sniffed, ≤ 2 MB) on voter screens, workspace and PDFs |
| 10 Analytics and reports | Every figure in the brief, incl. eligible voters and position-level turnout; certified result records; PDF/Excel/CSV |
| 12 Frontend | Workspace addresses `/o/:orgSlug/...` (D-029), Organisation settings tabs, announcement banner; IDA artwork replaced; clicked through in a browser |

**Verification**:
- 2026-12-03: fresh DB, 17 migrations; no drift; **212/212 tests**; client builds; browser click-through of workspace, console and voter flow at desktop and phone widths.
- 2026-11-23 (not re-run since): legacy rehearsal kept the original data byte-identical; workspace end-to-end 25/25; console end-to-end 29/29.

## Current phase
Phases 2 to 10, 12 and the automated part of 16 are done. Still open:
- Phase 13 (needs the owner's dump);
- the production-readiness items;

## Pending (recommended order)
1. **Phase 13**: IDA migration rehearsal on a real dump (needs the owner).
2. The production-readiness items: load test, backup/restore drill, provider sandbox, external review of the secret ballot.

## Known issues
1. Fixed in Phase 7: raw voting links can no longer be retrieved (G2), and the delivery webhook exists (G3).
2. Messaging has not yet been tried against live provider accounts (Twilio code is IDA's; Resend is tested against a local fake that follows its documentation). The Resend delivery webhook exists (D-027).
3. Fixed in Phase 6: IDA wording (G8) is gone from voter screens, messages, PDFs and receipts. Remaining: admin schedule fields use the device time zone, not the organisation's.
4. Fixed 2026-11-29 (D-026): password resets (G9), invitations and approval/rejection notices are emailed.
5. Fixed 2026-12-03: the UI was clicked through in a browser (desktop and phone) on local demo data. Not yet tried on real devices or with assistive technology.
6. Fixed 2026-12-03 (D-029): workspace addresses are `/o/:orgSlug/...`; old `/admin/...` addresses redirect.
7. The client's membership list is loaded at sign-in. A role change by someone else shows in the navigation after the next sign-in or page reload; the server applies it at once.
8. Fixed in 2.4: tenant RLS policies are built (D-024). The workspace end-to-end script still uses endpoints removed in Phase 7 and needs updating.
10. Reloading a page while the first session refresh is still in flight can sign the person out (refresh-token rotation; existed before). Follow-up: a short grace period for the rotated token.
9. Sign-in matches the email address case-sensitively (password reset and invitations do not). Changing it needs a decision on existing accounts that differ only by case.

## Blockers
None.

## Needs the owner (not blocking)
- Committed and pushed 2026-12-03 to `obende-m/Elections` (branch `platform/foundation`) on the owner's instruction.
- Supabase project and hosting for the platform: deferred by the owner ("later").
- Recommended for the **live IDA system**: check whether RLS is off on its Supabase tables (baseline G6).

## How to run locally
- Server: `cd server && npm ci`. Set `DATABASE_URL`/`DIRECT_URL` to a Postgres database whose name ends in `_test` for tests, then `npx prisma migrate deploy && npm test`.
- Demo data: set the `SEED_ADMIN_*` variables, then run `npm run prisma:seed` (creates the platform super admin) and `npx ts-node prisma/seed-demo.ts` (localhost only: a "Demo Community Association" owned by that admin).
- Client: `cd client && npm ci && npm run dev`.
  - Sign in at `/admin/login` with the seed admin; platform staff without an organisation land on `/platform`.
  - Organisations can self-register at `/register`.

## Next recommended action
**Phase 13 IDA migration rehearsal** on a real dump, which needs the owner. Without it: updating the workspace end-to-end script to the Phase 7 flow, and the react-router v7 upgrade (D-025).

**Before any live send**: configure `PUBLIC_SERVER_URL` and `TWILIO_AUTH_TOKEN` (delivery webhook), the provider credentials (`SMS_ENABLED`/`WHATSAPP_ENABLED` + Twilio, or `EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + `EMAIL_FROM`), and do a sandbox trial with a handful of test numbers.

**Operational note for secret elections**: never rotate `TOKEN_ENCRYPTION_KEY` while a secret election is open (D-022).
