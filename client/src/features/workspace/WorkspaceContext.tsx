import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { electionsApi } from '../elections/electionsApi';
import type { ElectionSummary } from '../elections/types';
import type { MembershipSummary, OrgPermission } from '../auth/types';
import { rememberedWorkspace, setWorkspace } from '../../lib/workspace';
import { Button, ErrorState, Icon, LoadingState, errorMessage } from '../../components/ui';
import { CreateElectionModal } from './CreateElectionModal';

export interface WorkspaceValue {
  organization: MembershipSummary;
  organizations: MembershipSummary[];
  elections: ElectionSummary[];
  election: ElectionSummary;
  /** UI hint only: the server enforces the same permission on every request. */
  can: (permission: OrgPermission) => boolean;
  selectOrganization: (organizationId: string) => void;
  selectElection: (electionId: string) => void;
  openCreateElection: () => void;
}

const WorkspaceContext = createContext<{ ready: WorkspaceValue | null; gate: ReactNode; pageKey: string; base: string | null } | null>(null);

export const ELECTIONS_KEY = 'org-elections';

/** Old `/admin/<page>` addresses (bookmarks, emails) → the page name under `/o/:orgSlug/`. */
function pageFromPath(pathname: string): string {
  const legacy = pathname.match(/^\/admin\/([^/]+)/)?.[1];
  if (legacy === 'users') return 'members';
  return legacy ?? 'dashboard';
}

/** `/o/:orgSlug/<page>`: the organisation is part of every workspace address (D-005). */
export function workspacePath(slug: string, page = 'dashboard'): string {
  return `/o/${encodeURIComponent(slug)}/${page.replace(/^\//, '')}`;
}

/**
 * Decides which organisation and election every admin page works in, and refuses to render pages until
 * both exist. Switching discards every cached query and remounts the pages, so data from one
 * organisation or election can never be shown inside another.
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const organizations = user?.organizations ?? [];

  // The address decides the organisation; a membership is still required (and checked by the server).
  const slugMatch = useMatch('/o/:orgSlug/*');
  const orgSlug = slugMatch?.params.orgSlug;
  const currentPage = slugMatch?.params['*']?.split('/')[0] || 'dashboard';
  const fallback = organizations.find((o) => o.organizationId === rememberedWorkspace.orgId()) ?? organizations[0];
  const organization = orgSlug ? organizations.find((o) => o.slug === orgSlug) : fallback;
  const orgId = organization?.organizationId;
  const isActive = organization?.organizationStatus === 'ACTIVE';

  const electionsQuery = useQuery({
    queryKey: [ELECTIONS_KEY, orgId],
    queryFn: () => electionsApi.list(orgId!),
    enabled: Boolean(orgId && isActive),
  });
  const elections = electionsQuery.data?.elections ?? [];

  const [electionChoice, setElectionChoice] = useState<Record<string, string>>({});
  const chosenId = orgId ? (electionChoice[orgId] ?? rememberedWorkspace.electionId(orgId)) : undefined;
  const election = elections.find((e) => e.id === chosenId) ?? elections.find((e) => e.status !== 'ARCHIVED') ?? elections[0];

  const [createOpen, setCreateOpen] = useState(false);

  // Everything except the election lists themselves belongs to one workspace.
  const forgetWorkspaceData = useCallback(() => {
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== ELECTIONS_KEY && q.queryKey[0] !== 'public-platform' });
  }, [queryClient]);

  // However the organisation changes (switcher, link, back button), drop the previous one's data
  // before anything renders, so it can never appear inside another organisation.
  const lastOrgId = useRef(orgId);
  if (lastOrgId.current !== orgId) {
    forgetWorkspaceData();
    lastOrgId.current = orgId;
  }
  useEffect(() => {
    if (orgId) rememberedWorkspace.saveOrg(orgId);
  }, [orgId]);

  const selectOrganization = useCallback(
    (id: string) => {
      const next = organizations.find((o) => o.organizationId === id);
      if (!next || id === orgId) return;
      navigate(workspacePath(next.slug, currentPage));
    },
    [orgId, organizations, navigate, currentPage]
  );

  const selectElection = useCallback(
    (id: string) => {
      if (!orgId || id === election?.id) return;
      forgetWorkspaceData();
      rememberedWorkspace.saveElection(orgId, id);
      setElectionChoice((prev) => ({ ...prev, [orgId]: id }));
    },
    [orgId, election?.id, forgetWorkspaceData]
  );

  // Set synchronously, before any page below issues a request.
  setWorkspace(orgId ? { orgId, electionId: election?.id ?? null } : null);

  const value = useMemo<WorkspaceValue | null>(
    () =>
      organization && election
        ? {
            organization,
            organizations,
            elections,
            election,
            can: (p) => organization.permissions.includes(p),
            selectOrganization,
            selectElection,
            openCreateElection: () => setCreateOpen(true),
          }
        : null,
    [organization, organizations, elections, election, selectOrganization, selectElection]
  );

  const createModal = orgId && organization?.permissions.includes('election.create') && (
    <CreateElectionModal
      open={createOpen}
      orgId={orgId}
      onClose={() => setCreateOpen(false)}
      onCreated={(id) => {
        forgetWorkspaceData();
        rememberedWorkspace.saveElection(orgId, id);
        setElectionChoice((prev) => ({ ...prev, [orgId]: id }));
      }}
    />
  );

  // An address without an organisation (`/admin/...`, `/o`): go to the same page in the remembered one.
  if (!orgSlug && fallback) {
    return <Navigate to={`${workspacePath(fallback.slug, pageFromPath(location.pathname))}${location.search}`} replace />;
  }

  let gate: ReactNode = null;
  if (orgSlug && !organization) {
    gate = (
      <WorkspaceGate
        icon="domain_disabled"
        title="Organization not found"
        body="There is no organization at this address, or you are not a member of it."
        others={organizations}
        onSwitch={selectOrganization}
      />
    );
  } else if (!organization) {
    gate = <NoOrganization platformStaff={Boolean(user?.platformRole)} />;
  } else if (!isActive) {
    gate = (
      <WorkspaceGate
        icon="block"
        title={`${organization.name} is ${organization.organizationStatus === 'PENDING_APPROVAL' ? 'awaiting approval' : organization.organizationStatus.toLowerCase()}`}
        body="Its elections and records are unavailable until the platform administrators reactivate it. Nothing has been deleted."
        others={organizations.filter((o) => o.organizationId !== orgId)}
        onSwitch={selectOrganization}
      />
    );
  } else if (electionsQuery.isLoading) {
    gate = <LoadingState label="Loading elections…" className="py-24" />;
  } else if (electionsQuery.isError) {
    gate = <ErrorState message={errorMessage(electionsQuery.error)} retrying={electionsQuery.isFetching} onRetry={() => void electionsQuery.refetch()} />;
  } else if (!value) {
    const canCreate = organization.permissions.includes('election.create');
    gate = (
      <WorkspaceGate
        icon="how_to_vote"
        title={`No elections in ${organization.name} yet`}
        body={canCreate ? 'Create the first election to start adding positions, candidates and voters.' : 'An organization admin or electoral committee member must create the first election.'}
        action={canCreate ? <Button leftIcon="add" onClick={() => setCreateOpen(true)}>Create election</Button> : undefined}
        others={organizations.filter((o) => o.organizationId !== orgId)}
        onSwitch={selectOrganization}
      />
    );
  }

  return (
    <WorkspaceContext.Provider value={{ ready: value, gate, pageKey: `${orgId}:${election?.id}`, base: organization ? workspacePath(organization.slug, '').replace(/\/$/, '') : null }}>
      {children}
      {createModal}
    </WorkspaceContext.Provider>
  );
}

/** Renders the admin page only once a workspace is ready (keyed, so a switch remounts it); otherwise the reason it is not. */
export function WorkspaceOutlet({ children }: { children: ReactNode }) {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('WorkspaceOutlet must be used within a WorkspaceProvider');
  if (ctx.gate || !ctx.ready) return <>{ctx.gate}</>;
  return <Fragment key={ctx.pageKey}>{children}</Fragment>;
}

/** Builds workspace links: `to('voters')` → `/o/:orgSlug/voters`. */
export function useWorkspaceLink(): (page: string) => string {
  const base = useContext(WorkspaceContext)?.base;
  return useCallback((page: string) => (base ? `${base}/${page.replace(/^\//, '')}` : `/admin/${page.replace(/^\//, '')}`), [base]);
}

/** For chrome (sidebar, header) that renders whether or not a workspace is ready. */
export function useOptionalWorkspace(): WorkspaceValue | null {
  return useContext(WorkspaceContext)?.ready ?? null;
}

/** For admin pages: they only ever render inside WorkspaceOutlet, i.e. once a workspace is ready. */
export function useWorkspace(): WorkspaceValue {
  const ctx = useContext(WorkspaceContext)?.ready;
  if (!ctx) throw new Error('useWorkspace must be used inside a ready workspace');
  return ctx;
}

function WorkspaceGate({
  icon,
  title,
  body,
  action,
  others,
  onSwitch,
}: {
  icon: string;
  title: string;
  body: string;
  action?: ReactNode;
  others: MembershipSummary[];
  onSwitch: (id: string) => void;
}) {
  return (
    <section className="animate-rise rounded-2xl border border-outline-variant bg-surface-container-lowest px-6 py-16 text-center flex flex-col items-center">
      <span className="w-12 h-12 rounded-2xl bg-surface-container text-on-surface-variant flex items-center justify-center mb-5">
        <Icon name={icon} size={22} />
      </span>
      <h1 className="font-serif text-headline-lg">{title}</h1>
      <p className="mt-2 text-body-md text-secondary max-w-md">{body}</p>
      {action && <div className="mt-6">{action}</div>}
      {others.length > 0 && (
        <div className="mt-8 flex flex-col items-center gap-2">
          <p className="eyebrow">Your other organizations</p>
          <div className="flex flex-wrap justify-center gap-2">
            {others.map((o) => (
              <Button key={o.organizationId} variant="secondary" size="sm" onClick={() => onSwitch(o.organizationId)}>
                {o.name}
              </Button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function NoOrganization({ platformStaff }: { platformStaff: boolean }) {
  return (
    <WorkspaceGate
      icon="domain_disabled"
      title="You are not a member of any organization"
      body={
        platformStaff
          ? 'Your account administers the platform. Platform staff have no access to an organization’s elections unless that organization adds them as a member. Use the platform console instead.'
          : 'Ask an administrator of your organization to add you. Your access appears here as soon as they do.'
      }
      others={[]}
      onSwitch={() => undefined}
    />
  );
}
