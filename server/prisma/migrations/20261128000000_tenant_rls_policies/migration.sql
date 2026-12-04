-- Tenant isolation layer L6 (docs/TENANT_SECURITY.md, D-019, D-024).
--
-- Inside organisation routes the application switches each transaction to the non-owner role
-- "platform_app" and sets app.org_id to the organisation it verified (src/lib/prisma.ts). The policies
-- below then limit every table to that organisation, so a query that forgets its WHERE clause returns
-- the caller's own rows only. With app.org_id unset, platform_app sees nothing (fails closed).
-- Outside organisation routes (sign-in, voting links, the platform console, background workers) the
-- application keeps its owner connection; nothing about those paths changes here.
--
-- Additive only: no table, column or row is changed.

-- 1. The role. NOLOGIN: nobody connects as it; the app's own user switches to it per transaction.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_app') THEN
    CREATE ROLE platform_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;

-- The connecting user must be able to switch to it (a no-op for superusers, who always can).
GRANT platform_app TO CURRENT_USER;

GRANT USAGE ON SCHEMA public TO platform_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO platform_app;
REVOKE ALL ON TABLE "_prisma_migrations" FROM platform_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO platform_app;
-- Future tables get the same grants; with RLS on and no policy they stay invisible to platform_app
-- until a policy is written (tests/tenant-rls.test.ts requires one for every table).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO platform_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO platform_app;

-- 2. The current organisation, or NULL when none was set (every comparison with NULL is false).
CREATE OR REPLACE FUNCTION app_current_org() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '') $$;

-- 3. Organisation-owned tables: the row's organisation must be the current one, for reads and writes.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'elections', 'organization_memberships', 'positions', 'candidates', 'voters', 'voting_tokens',
    'votes', 'pending_ballots', 'message_logs', 'distribution_campaigns', 'distribution_recipients',
    'otp_challenges', 'audit_logs'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL TO platform_app '
      'USING ("organizationId" = (SELECT app_current_org())) '
      'WITH CHECK ("organizationId" = (SELECT app_current_org()))', t);
  END LOOP;
END $$;

-- 4. Election-owned tables without their own organisation column: through their election.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'election_tallies', 'position_tallies', 'candidate_tallies', 'activity_buckets', 'election_result_snapshots'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %1$I FOR ALL TO platform_app '
      'USING (EXISTS (SELECT 1 FROM elections e WHERE e.id = %1$I."electionId" AND e."organizationId" = (SELECT app_current_org()))) '
      'WITH CHECK (EXISTS (SELECT 1 FROM elections e WHERE e.id = %1$I."electionId" AND e."organizationId" = (SELECT app_current_org())))', t);
  END LOOP;
END $$;

-- 5. The organisation itself: read and update its own profile only. Creating, deleting and
--    approving organisations are platform operations and never happen in organisation routes.
CREATE POLICY tenant_select ON organizations FOR SELECT TO platform_app
  USING (id = (SELECT app_current_org()));
CREATE POLICY tenant_update ON organizations FOR UPDATE TO platform_app
  USING (id = (SELECT app_current_org())) WITH CHECK (id = (SELECT app_current_org()));

-- 6. Accounts are global (one person can belong to several organisations).
--    An organisation may change an account (reset its password) only when the account is
--    *managed by* it: a member here, a member of no other organisation, and holding no platform
--    role. Otherwise an administrator of one organisation could take over an account that also
--    controls another (access-control test "no cross-org takeover"). Answering that needs a look at
--    other organisations' memberships, which platform_app cannot see, so this narrow function answers
--    the yes/no question and nothing else. It runs as the table owner (SECURITY DEFINER), with a
--    fixed search_path.
CREATE OR REPLACE FUNCTION account_managed_by_org(p_user_id text, p_org_id text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT p_org_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM organization_memberships WHERE "userId" = p_user_id AND "organizationId" = p_org_id)
       AND NOT EXISTS (SELECT 1 FROM organization_memberships WHERE "userId" = p_user_id AND "organizationId" <> p_org_id)
       AND NOT EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND "platformRole" IS NOT NULL)
  $$;
REVOKE ALL ON FUNCTION account_managed_by_org(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_managed_by_org(text, text) TO platform_app;

--    Read: any account. Adding a member looks an email up across the platform so an existing person
--    is linked rather than duplicated.
--    Create: allowed (a new member's account).
--    Change: only accounts managed by the current organisation (above).
--    No deletes.
CREATE POLICY tenant_select ON users FOR SELECT TO platform_app USING (true);
CREATE POLICY tenant_insert ON users FOR INSERT TO platform_app WITH CHECK (true);
CREATE POLICY tenant_update ON users FOR UPDATE TO platform_app
  USING (account_managed_by_org(id, (SELECT app_current_org())))
  WITH CHECK (account_managed_by_org(id, (SELECT app_current_org())));

-- 7. Sign-in sessions: an organisation may see or end only the sessions of accounts it manages (after
--    a password reset), so it can never sign a shared account out of another organisation. Sessions
--    are created and rotated only by sign-in, outside organisation routes.
CREATE POLICY tenant_select ON sessions FOR SELECT TO platform_app
  USING (account_managed_by_org("userId", (SELECT app_current_org())));
CREATE POLICY tenant_delete ON sessions FOR DELETE TO platform_app
  USING (account_managed_by_org("userId", (SELECT app_current_org())));
