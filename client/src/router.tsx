import { lazy, Suspense, type ReactElement } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import { ProtectedRoute } from './features/auth/ProtectedRoute';
import { NotFoundPage } from './pages/NotFoundPage';
import { ContentFallback, FullPageFallback } from './components/RouteFallback';
import { RouteError } from './components/RouteError';

/*
 * Route-level code splitting. The whole voter flow is loaded through the single barrel src/pages/voter/index.ts, giving one small
 * chunk so a voter on a phone downloads nothing admin-related, while
 * the admin shell and each admin page load only when an authenticated admin navigates to them.
 */

// Layouts
const AdminLayout = lazy(() => import('./layouts/AdminLayout').then((m) => ({ default: m.AdminLayout })));
const AccountLayout = lazy(() => import('./layouts/AccountLayout').then((m) => ({ default: m.AccountLayout })));
const VoterLayout = lazy(() => import('./pages/voter').then((m) => ({ default: m.VoterLayout })));

// Admin
const LoginPage = lazy(() => import('./features/auth/LoginPage').then((m) => ({ default: m.LoginPage })));
const ForgotPasswordPage = lazy(() => import('./features/auth/AccountPages').then((m) => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => import('./features/auth/AccountPages').then((m) => ({ default: m.ResetPasswordPage })));
const InvitePage = lazy(() => import('./features/auth/AccountPages').then((m) => ({ default: m.InvitePage })));
const DashboardPage = lazy(() => import('./pages/admin/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const CandidatesPage = lazy(() => import('./pages/admin/CandidatesPage').then((m) => ({ default: m.CandidatesPage })));
const PositionsPage = lazy(() => import('./pages/admin/PositionsPage').then((m) => ({ default: m.PositionsPage })));
const VotersPage = lazy(() => import('./pages/admin/VotersPage').then((m) => ({ default: m.VotersPage })));
const ResultsPage = lazy(() => import('./pages/admin/ResultsPage').then((m) => ({ default: m.ResultsPage })));
const ReportsPage = lazy(() => import('./pages/admin/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const AuditPage = lazy(() => import('./pages/admin/AuditPage').then((m) => ({ default: m.AuditPage })));
const SettingsPage = lazy(() => import('./pages/admin/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const VoteRecordsPage = lazy(() => import('./pages/admin/VoteRecordsPage').then((m) => ({ default: m.VoteRecordsPage })));
const DistributionPage = lazy(() => import('./pages/admin/DistributionPage').then((m) => ({ default: m.DistributionPage })));
const ElectionsPage = lazy(() => import('./pages/admin/ElectionsPage').then((m) => ({ default: m.ElectionsPage })));
const MembersPage = lazy(() => import('./pages/admin/MembersPage').then((m) => ({ default: m.MembersPage })));
const OrganizationPage = lazy(() => import('./pages/admin/OrganizationPage').then((m) => ({ default: m.OrganizationPage })));

// Platform console + public registration
const PlatformLayout = lazy(() => import('./layouts/PlatformLayout').then((m) => ({ default: m.PlatformLayout })));
const PlatformOverviewPage = lazy(() => import('./pages/platform/PlatformOverviewPage').then((m) => ({ default: m.PlatformOverviewPage })));
const PlatformOrganizationsPage = lazy(() => import('./pages/platform/PlatformOrganizationsPage').then((m) => ({ default: m.PlatformOrganizationsPage })));
const PlatformStaffPage = lazy(() => import('./pages/platform/PlatformStaffPage').then((m) => ({ default: m.PlatformStaffPage })));
const PlatformAuditPage = lazy(() => import('./pages/platform/PlatformAuditPage').then((m) => ({ default: m.PlatformAuditPage })));
const PlatformActivityPage = lazy(() => import('./pages/platform/PlatformActivityPage').then((m) => ({ default: m.PlatformActivityPage })));
const PlatformUsersPage = lazy(() => import('./pages/platform/PlatformUsersPage').then((m) => ({ default: m.PlatformUsersPage })));
const PlatformSettingsPage = lazy(() => import('./pages/platform/PlatformSettingsPage').then((m) => ({ default: m.PlatformSettingsPage })));
const RegisterOrganizationPage = lazy(() => import('./pages/RegisterOrganizationPage').then((m) => ({ default: m.RegisterOrganizationPage })));

// Voter
const WelcomePage = lazy(() => import('./pages/voter').then((m) => ({ default: m.WelcomePage })));
const TokenEntryPage = lazy(() => import('./pages/voter').then((m) => ({ default: m.TokenEntryPage })));
const VerifyPage = lazy(() => import('./pages/voter').then((m) => ({ default: m.VerifyPage })));
const OtpPage = lazy(() => import('./pages/voter').then((m) => ({ default: m.OtpPage })));
const SelectCandidatePage = lazy(() => import('./pages/voter').then((m) => ({ default: m.SelectCandidatePage })));
const ReviewPage = lazy(() => import('./pages/voter').then((m) => ({ default: m.ReviewPage })));
const SuccessPage = lazy(() => import('./pages/voter').then((m) => ({ default: m.SuccessPage })));
const ClosedPage = lazy(() => import('./pages/voter').then((m) => ({ default: m.ClosedPage })));

/** Wraps a lazily-loaded layout; the whole screen is the fallback because there is no chrome to keep yet. */
const withLayoutSuspense = (element: ReactElement) => <Suspense fallback={<FullPageFallback />}>{element}</Suspense>;
/** Wraps a lazily-loaded page rendered inside an already-visible layout. */
const withPageSuspense = (element: ReactElement) => <Suspense fallback={<ContentFallback />}>{element}</Suspense>;

export const router = createBrowserRouter([
  {
    // Pathless root route: one error boundary for every route, including failed chunk loads.
    errorElement: <RouteError />,
    children: [
      { path: '/', element: <Navigate to="/vote" replace /> },
      { path: '/admin/login', element: withLayoutSuspense(<LoginPage />) },
      {
        element: withLayoutSuspense(<AccountLayout />),
        children: [
          { path: '/admin/forgot-password', element: withLayoutSuspense(<ForgotPasswordPage />) },
          { path: '/admin/reset-password', element: withLayoutSuspense(<ResetPasswordPage />) },
          { path: '/invite', element: withLayoutSuspense(<InvitePage />) },
        ],
      },
      { path: '/register', element: withLayoutSuspense(<RegisterOrganizationPage />) },
      {
        element: <ProtectedRoute />,
        children: [
          {
            element: withLayoutSuspense(<PlatformLayout />),
            children: [
              { path: '/platform', element: withPageSuspense(<PlatformOverviewPage />) },
              { path: '/platform/organizations', element: withPageSuspense(<PlatformOrganizationsPage />) },
              { path: '/platform/staff', element: withPageSuspense(<PlatformStaffPage />) },
              { path: '/platform/audit', element: withPageSuspense(<PlatformAuditPage />) },
              { path: '/platform/activity', element: withPageSuspense(<PlatformActivityPage />) },
              { path: '/platform/users', element: withPageSuspense(<PlatformUsersPage />) },
              { path: '/platform/settings', element: withPageSuspense(<PlatformSettingsPage />) },
            ],
          },
          {
            // Organisation workspace: /o/:orgSlug/<page>. Old /admin/<page> addresses (and /o) land here too,
            // and WorkspaceProvider redirects them to the same page in the remembered organisation.
            element: withLayoutSuspense(<AdminLayout />),
            children: [
              { path: '/o/:orgSlug', element: <Navigate to="dashboard" replace /> },
              { path: '/o/:orgSlug/dashboard', element: withPageSuspense(<DashboardPage />) },
              { path: '/o/:orgSlug/candidates', element: withPageSuspense(<CandidatesPage />) },
              { path: '/o/:orgSlug/positions', element: withPageSuspense(<PositionsPage />) },
              { path: '/o/:orgSlug/voters', element: withPageSuspense(<VotersPage />) },
              { path: '/o/:orgSlug/results', element: withPageSuspense(<ResultsPage />) },
              { path: '/o/:orgSlug/vote-records', element: withPageSuspense(<VoteRecordsPage />) },
              { path: '/o/:orgSlug/members', element: withPageSuspense(<MembersPage />) },
              { path: '/o/:orgSlug/organization', element: withPageSuspense(<OrganizationPage />) },
              { path: '/o/:orgSlug/elections', element: withPageSuspense(<ElectionsPage />) },
              { path: '/o/:orgSlug/distribution', element: withPageSuspense(<DistributionPage />) },
              { path: '/o/:orgSlug/reports', element: withPageSuspense(<ReportsPage />) },
              { path: '/o/:orgSlug/audit', element: withPageSuspense(<AuditPage />) },
              { path: '/o/:orgSlug/settings', element: withPageSuspense(<SettingsPage />) },
              { path: '/o/:orgSlug/*', element: <NotFoundPage /> },
              { path: '/o', element: null },
              { path: '/admin/*', element: null },
            ],
          },
        ],
      },
      {
        element: withLayoutSuspense(<VoterLayout />),
        children: [
          { path: '/vote', element: withPageSuspense(<WelcomePage />) },
          { path: '/vote/verify', element: withPageSuspense(<VerifyPage />) },
          { path: '/vote/otp', element: withPageSuspense(<OtpPage />) },
          { path: '/vote/select/:positionId', element: withPageSuspense(<SelectCandidatePage />) },
          { path: '/vote/review', element: withPageSuspense(<ReviewPage />) },
          { path: '/vote/success', element: withPageSuspense(<SuccessPage />) },
          { path: '/vote/closed', element: withPageSuspense(<ClosedPage />) },
          { path: '/vote/:token', element: withPageSuspense(<TokenEntryPage />) },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
