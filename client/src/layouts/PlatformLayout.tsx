import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, ScrollRestoration, useLocation, useNavigate } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { Icon } from '../components/ui';
import { Brand } from '../components/Brand';
import { RestrictedNotice } from '../components/AdminNotices';
import { cn } from '../lib/cn';
import { queryClient } from '../lib/queryClient';
import { useAuth } from '../features/auth/AuthContext';
import { PLATFORM_ROLE_LABEL } from '../features/platform/platformApi';

const NAV: { to: string; label: string; icon: string; permission: string }[] = [
  { to: '/platform', label: 'Overview', icon: 'dashboard', permission: 'platform.organizations.view' },
  { to: '/platform/organizations', label: 'Organizations', icon: 'domain', permission: 'platform.organizations.view' },
  { to: '/platform/activity', label: 'Activity', icon: 'monitoring', permission: 'platform.organizations.view' },
  { to: '/platform/users', label: 'Users', icon: 'group', permission: 'platform.users.manage' },
  { to: '/platform/staff', label: 'Platform staff', icon: 'admin_panel_settings', permission: 'platform.users.manage' },
  { to: '/platform/audit', label: 'Platform audit', icon: 'security', permission: 'platform.audit.view' },
  { to: '/platform/settings', label: 'Settings', icon: 'settings', permission: 'platform.organizations.view' },
];

/**
 * Platform console shell: separate from any organisation workspace. It manages organisations and staff
 * and never shows an organisation's elections, voters or ballots (the API does not expose them here).
 */
function PlatformShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => setNavOpen(false), [location.pathname]);

  if (!user?.platformRole) {
    return (
      <main className="min-h-screen bg-background px-4 py-16 max-w-3xl mx-auto">
        <RestrictedNotice title="Platform staff only">The platform console is only available to platform administrators. Your organization work happens in the workspace.</RestrictedNotice>
        <p className="mt-6 text-center">
          <Link className="text-primary font-medium hover:underline" to="/admin/dashboard">
            Go to my organization workspace
          </Link>
        </p>
      </main>
    );
  }

  const items = NAV.filter((i) => user.platformPermissions.includes(i.permission));
  const handleLogout = async () => {
    await logout();
    navigate('/admin/login', { replace: true });
  };

  return (
    <div className="min-h-screen bg-background text-on-background overflow-x-clip">
      <div className={cn('lg:hidden fixed inset-0 z-40 bg-[#15181a]/40 transition-opacity', navOpen ? 'opacity-100' : 'opacity-0 pointer-events-none')} onClick={() => setNavOpen(false)} aria-hidden="true" />
      <aside
        aria-label="Platform navigation"
        className={cn(
          'fixed inset-y-0 left-0 z-50 w-[16rem] bg-on-background text-on-primary flex flex-col transition-transform duration-300 lg:translate-x-0',
          navOpen ? 'translate-x-0' : '-translate-x-full max-lg:invisible'
        )}
      >
        <div className="h-[4.5rem] px-5 flex items-center border-b border-white/10">
          <Link to="/platform" className="rounded-lg">
            <Brand inverse name="Platform" subtitle="Console" markSize={34} />
          </Link>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-4">
          <ul className="space-y-0.5">
            {items.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.to === '/platform'}
                  className={({ isActive }) => cn('flex items-center gap-3 h-10 px-3 rounded-lg text-[0.875rem] transition-colors', isActive ? 'bg-white/12 text-on-primary font-medium' : 'text-on-primary/70 hover:bg-white/8 hover:text-on-primary')}
                >
                  <Icon name={item.icon} size={18} />
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
          {user.organizations.length > 0 && (
            <Link to="/admin/dashboard" className="mt-6 mx-3 flex items-center gap-2 text-[0.8125rem] text-on-primary/70 hover:text-on-primary">
              <Icon name="arrow_back" size={15} />
              My organization workspace
            </Link>
          )}
        </nav>
        <div className="p-3 border-t border-white/10 flex items-center gap-3">
          <div className="min-w-0 flex-1 px-2">
            <p className="text-[0.875rem] font-medium truncate">{user.fullName}</p>
            <p className="text-[0.75rem] text-on-primary/60 truncate">{PLATFORM_ROLE_LABEL[user.platformRole]}</p>
          </div>
          <button type="button" onClick={handleLogout} aria-label="Sign out" title="Sign out" className="w-9 h-9 rounded-lg flex items-center justify-center text-on-primary/70 hover:text-on-primary hover:bg-white/10">
            <Icon name="logout" size={18} />
          </button>
        </div>
      </aside>

      <div className="lg:pl-[16rem] min-h-screen flex flex-col">
        <header className="lg:hidden sticky top-0 z-30 h-14 bg-background/90 backdrop-blur border-b border-outline-variant px-4 flex items-center">
          <button type="button" aria-label="Open navigation" onClick={() => setNavOpen(true)} className="w-10 h-10 -ml-2 rounded-lg flex items-center justify-center hover:bg-surface-container-low">
            <Icon name="menu" />
          </button>
          <span className="ml-2 font-medium">Platform console</span>
        </header>
        <main className="flex-1 w-full max-w-[84rem] mx-auto px-4 sm:px-6 lg:px-10 py-8 lg:py-10 flex flex-col gap-8">
          <Outlet />
        </main>
        <footer className="border-t border-outline-variant px-4 sm:px-6 lg:px-10 py-5 text-[0.75rem] text-secondary font-mono uppercase tracking-[0.1em]">
          Platform actions are audit-logged · No organization’s ballots are visible here
        </footer>
      </div>
      <ScrollRestoration />
    </div>
  );
}

export function PlatformLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <PlatformShell />
    </QueryClientProvider>
  );
}
