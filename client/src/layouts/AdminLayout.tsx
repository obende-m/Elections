import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, ScrollRestoration, useLocation, useNavigate } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { ElectionStatusBadge, Icon } from '../components/ui';
import { Brand } from '../components/Brand';
import { cn } from '../lib/cn';
import { useAuth } from '../features/auth/AuthContext';
import { queryClient } from '../lib/queryClient';
import { useCurrentElection } from '../features/elections/useElection';
import { BackToTopButton } from '../components/BackToTopButton';
import { ORG_ROLE_LABEL, type OrgPermission } from '../features/auth/types';
import { WorkspaceOutlet, WorkspaceProvider, useOptionalWorkspace, useWorkspaceLink, type WorkspaceValue } from '../features/workspace/WorkspaceContext';
import { usePublicPlatformInfo } from '../features/platform/publicPlatform';

interface NavItem {
  /** Page name under /o/:orgSlug/. */
  to: string;
  label: string;
  icon: string;
  /** Shown only with this permission in the current organisation; the server is the real boundary. */
  permission?: OrgPermission;
  openBallotOnly?: boolean;
  secretBallotOnly?: boolean;
}

const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Election',
    items: [
      { to: 'dashboard', label: 'Overview', icon: 'dashboard' },
      { to: 'elections', label: 'All elections', icon: 'ballot' },
      { to: 'results', label: 'Results', icon: 'analytics' },
      // Individual vote records are committee-only; the server is the real boundary.
      { to: 'vote-records', label: 'Vote records', icon: 'visibility', permission: 'votes.records.view', openBallotOnly: true },
      { to: 'vote-records', label: 'Receipt check', icon: 'receipt_long', permission: 'receipts.verify', secretBallotOnly: true },
    ],
  },
  {
    title: 'Ballot',
    items: [
      { to: 'positions', label: 'Positions', icon: 'list_alt' },
      { to: 'candidates', label: 'Candidates', icon: 'groups' },
    ],
  },
  {
    title: 'Electorate',
    items: [
      { to: 'voters', label: 'Voters', icon: 'person_search' },
      { to: 'distribution', label: 'Send voting links', icon: 'send', permission: 'distribution.view' },
    ],
  },
  {
    title: 'Oversight',
    items: [
      { to: 'reports', label: 'Reports', icon: 'description' },
      { to: 'audit', label: 'Audit trail', icon: 'security' },
    ],
  },
  {
    title: 'Administration',
    items: [
      { to: 'organization', label: 'Organisation settings', icon: 'apartment' },
      { to: 'members', label: 'Members & committee', icon: 'manage_accounts' },
      { to: 'settings', label: 'Election settings', icon: 'settings' },
    ],
  },
];

function initials(name?: string) {
  return (name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

function formatWindow(start: string | null | undefined, end: string | null | undefined, timeZone: string) {
  const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone });
  if (start && end) return `${fmt(start)} → ${fmt(end)}`;
  if (end) return `Closes ${fmt(end)}`;
  if (start) return `Opens ${fmt(start)}`;
  return 'No schedule set';
}

/** Organisation + election pickers. Only rendered once a workspace is ready. */
function WorkspaceSwitcher({ ws }: { ws: WorkspaceValue }) {
  const link = useWorkspaceLink();
  const { data: electionData } = useCurrentElection();
  const election = electionData?.election;
  const selectClass =
    'w-full h-9 rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 text-[0.8125rem] focus:outline-none focus:ring-2 focus:ring-primary/40';
  return (
    <div className="mx-4 mt-4 space-y-2.5">
      {ws.organizations.length > 1 && (
        <label className="block">
          <span className="eyebrow !text-[0.625rem] !text-outline">Organization</span>
          <select className={cn(selectClass, 'mt-1')} value={ws.organization.organizationId} onChange={(e) => ws.selectOrganization(e.target.value)}>
            {ws.organizations.map((o) => (
              <option key={o.organizationId} value={o.organizationId}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="block">
        <span className="eyebrow !text-[0.625rem] !text-outline">Election</span>
        <select className={cn(selectClass, 'mt-1')} value={ws.election.id} onChange={(e) => ws.selectElection(e.target.value)}>
          {ws.elections.map((e) => (
            <option key={e.id} value={e.id}>
              {e.title} ({e.year}){e.status === 'ARCHIVED' ? ' · archived' : ''}
            </option>
          ))}
        </select>
      </label>
      {ws.can('election.create') && (
        <button type="button" onClick={ws.openCreateElection} className="inline-flex items-center gap-1.5 text-[0.8125rem] font-medium text-primary hover:underline">
          <Icon name="add" size={15} />
          New election
        </button>
      )}
      {election && (
        <Link to={link('settings')} className="block rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5 hover:border-outline transition-colors">
          <div className="flex items-center justify-between gap-2">
            <span className="eyebrow">{election.year}</span>
            <ElectionStatusBadge status={election.status} locked={election.isLocked} />
          </div>
          <p className="mt-2 font-serif text-[1.05rem] leading-snug line-clamp-2">{election.title}</p>
          <p className="mt-1 text-[0.75rem] text-secondary tabular">{formatWindow(election.startTime, election.endTime, ws.organization.timezone || 'UTC')}</p>
        </Link>
      )}
    </div>
  );
}

function AdminShell() {
  const { user, logout } = useAuth();
  const ws = useOptionalWorkspace();
  const link = useWorkspaceLink();
  const { data: platformInfo } = usePublicPlatformInfo();
  const navigate = useNavigate();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);

  useEffect(() => setNavOpen(false), [location.pathname]);
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setNavOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [navOpen]);

  const handleLogout = async () => {
    await logout();
    navigate('/admin/login', { replace: true });
  };

  // No workspace (no organisation, inactive organisation, no election yet): no election navigation at all.
  const groups = ws
    ? NAV_GROUPS.map((g) => ({
        ...g,
        items: g.items.filter((i) => {
          const secret = ws.election.ballotSecrecy === 'SECRET';
          if ((i.openBallotOnly && secret) || (i.secretBallotOnly && !secret)) return false;
          return !i.permission || ws.can(i.permission);
        }),
      })).filter((g) => g.items.length > 0)
    : [];
  const orgName = ws?.organization.name;
  const current = NAV_GROUPS.flatMap((g) => g.items).find((i) => location.pathname.startsWith(link(i.to)));

  return (
    <div className="min-h-screen bg-background text-on-background overflow-x-clip">
      <a
        href="#admin-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:bg-on-background focus:text-on-primary focus:px-4 focus:py-2 focus:rounded-lg"
      >
        Skip to main content
      </a>

      {/* Mobile scrim */}
      <div
        className={cn('lg:hidden fixed inset-0 z-40 bg-[#15181a]/40 transition-opacity duration-200', navOpen ? 'opacity-100' : 'opacity-0 pointer-events-none')}
        onClick={() => setNavOpen(false)}
        aria-hidden="true"
      />

      <aside
        id="admin-sidebar"
        aria-label="Admin navigation"
        className={cn(
          'fixed inset-y-0 left-0 z-50 w-[17rem] bg-surface-bright border-r border-outline-variant flex flex-col',
          'transition-transform duration-300 ease-[var(--ease-out-quart)] lg:translate-x-0',
          navOpen ? 'translate-x-0 shadow-lg' : '-translate-x-full max-lg:invisible'
        )}
      >
        <div className="h-[4.5rem] px-5 flex items-center justify-between border-b border-outline-variant">
          <Link to={link('dashboard')} className="rounded-lg min-w-0 flex-1 flex" title={orgName}>
            <Brand name={orgName ?? 'Elections'} subtitle="Admin" logoUrl={ws?.organization.logoUrl} markSize={34} className="max-w-full" />
          </Link>
          <button
            type="button"
            className="lg:hidden w-10 h-10 rounded-lg flex items-center justify-center hover:bg-surface-container-low"
            aria-label="Close navigation"
            onClick={() => setNavOpen(false)}
          >
            <Icon name="close" />
          </button>
        </div>

        {ws && <WorkspaceSwitcher ws={ws} />}

        <nav className="flex-1 overflow-y-auto custom-scrollbar px-3 py-4 space-y-5">
          {groups.map((group) => (
            <div key={group.title}>
              <p className="px-3 mb-1.5 eyebrow !text-[0.625rem] !text-outline">{group.title}</p>
              <ul className="space-y-0.5">
                {group.items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={link(item.to)}
                      className={({ isActive }) =>
                        cn(
                          'group relative flex items-center gap-3 h-10 px-3 rounded-lg text-[0.875rem] transition-colors',
                          isActive ? 'bg-on-background text-on-primary font-medium' : 'text-on-surface-variant hover:bg-surface-container-low hover:text-on-background'
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <Icon name={item.icon} size={18} className={isActive ? 'text-primary-fixed-dim' : 'text-secondary group-hover:text-on-background'} />
                          {item.label}
                        </>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="p-3 border-t border-outline-variant">
          <div className="flex items-center gap-3 px-2 py-2">
            <span className="w-9 h-9 rounded-full bg-primary text-on-primary flex items-center justify-center text-[0.8125rem] font-semibold shrink-0">
              {initials(user?.fullName)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[0.875rem] font-medium truncate">{user?.fullName}</p>
              <p className="text-[0.75rem] text-secondary truncate">{ws ? ORG_ROLE_LABEL[ws.organization.role] : user?.platformRole ? 'Platform staff' : ''}</p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              aria-label="Sign out"
              title="Sign out"
              className="w-9 h-9 rounded-lg flex items-center justify-center text-secondary hover:text-error hover:bg-error-container/50 transition-colors"
            >
              <Icon name="logout" size={18} />
            </button>
          </div>
        </div>
      </aside>

      <div className="lg:pl-[17rem] min-h-screen flex flex-col">
        <header className="sticky top-0 z-30 h-[4.5rem] bg-background/85 backdrop-blur-md border-b border-outline-variant">
          <div className="h-full max-w-[90rem] mx-auto px-4 sm:px-6 lg:px-10 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                className="lg:hidden shrink-0 w-10 h-10 -ml-1 rounded-lg flex items-center justify-center hover:bg-surface-container-low"
                aria-label="Open navigation"
                aria-expanded={navOpen}
                aria-controls="admin-sidebar"
                onClick={() => setNavOpen(true)}
              >
                <Icon name="menu" />
              </button>
              <nav aria-label="Breadcrumb" className="min-w-0">
                <ol className="flex items-center gap-2 text-[0.875rem]">
                  <li className="hidden sm:block text-secondary">Admin</li>
                  <li className="hidden sm:block text-outline" aria-hidden="true">
                    /
                  </li>
                  <li className="font-medium truncate" aria-current="page">
                    {current?.label ?? 'Admin'}
                  </li>
                </ol>
              </nav>
            </div>
            <div className="flex items-center gap-2">
              {user?.platformRole && (
                <Link to="/platform" className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-[0.8125rem] font-medium text-on-surface-variant hover:bg-surface-container-low hover:text-on-background">
                  <Icon name="admin_panel_settings" size={15} />
                  <span className="hidden sm:inline">Platform console</span>
                </Link>
              )}
              <span className="hidden md:inline-flex items-center gap-1.5 h-8 px-3 rounded-full border border-outline-variant text-[0.75rem] text-secondary">
                <Icon name="lock" size={13} />
                Secure session
              </span>
              <Link
                to="/vote"
                target="_blank"
                rel="noopener"
                className="hidden sm:inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-[0.8125rem] font-medium text-on-surface-variant hover:bg-surface-container-low hover:text-on-background"
              >
                Voter portal
                <Icon name="arrow_forward" size={14} />
              </Link>
            </div>
          </div>
        </header>

        <main id="admin-main" tabIndex={-1} className="flex-1 w-full max-w-[90rem] mx-auto px-4 sm:px-6 lg:px-10 py-8 lg:py-10 flex flex-col gap-8 focus:outline-none">
          {platformInfo?.announcement && (
            <div role="status" className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-[0.875rem]">
              <Icon name="campaign" size={18} className="mt-0.5 shrink-0 text-warning" />
              <p>
                <span className="font-medium">Platform notice: </span>
                {platformInfo.announcement}
              </p>
            </div>
          )}
          <WorkspaceOutlet>
            <Outlet />
          </WorkspaceOutlet>
        </main>

        <footer className="border-t border-outline-variant">
          <div className="max-w-[90rem] mx-auto px-4 sm:px-6 lg:px-10 py-5 flex flex-col sm:flex-row justify-between gap-2 text-[0.75rem] text-secondary">
            <p>© {new Date().getFullYear()} {orgName ?? 'Election Management Platform'}{orgName ? ' · Electoral administration' : ''}</p>
            <p className="font-mono uppercase tracking-[0.1em]">All administrative actions are audit-logged</p>
          </div>
        </footer>
      </div>
      <ScrollRestoration />
      <BackToTopButton />
    </div>
  );
}

export function AdminLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <WorkspaceProvider>
        <AdminShell />
      </WorkspaceProvider>
    </QueryClientProvider>
  );
}
