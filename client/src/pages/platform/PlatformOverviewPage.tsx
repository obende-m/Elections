import { Link } from 'react-router-dom';
import { Badge, Button, Card, CardHeader, CardTitle, EmptyState, ErrorState, PageHeader, PageSkeleton, StatCard, errorMessage } from '../../components/ui';
import { useAuth } from '../../features/auth/AuthContext';
import { ORG_TYPE_LABEL, STATUS_ACTIONS, usePlatformHealth, usePlatformOverview } from '../../features/platform/platformApi';
import { useStatusAction } from '../../features/platform/useStatusAction';

function HealthRow({ label, ok, value }: { label: string; ok: boolean; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 border-b border-outline-variant last:border-0">
      <span className="text-[0.875rem]">{label}</span>
      <Badge variant={ok ? 'success' : 'warning'} dot>
        {value}
      </Badge>
    </div>
  );
}

export function PlatformOverviewPage() {
  const { user } = useAuth();
  const overview = usePlatformOverview();
  const health = usePlatformHealth();
  const { request, modal } = useStatusAction();
  const canManage = user?.platformPermissions.includes('platform.organizations.manage') ?? false;

  if (overview.isLoading) return <PageSkeleton />;
  if (overview.isError || !overview.data) return <ErrorState message={errorMessage(overview.error)} onRetry={() => void overview.refetch()} />;
  const o = overview.data;
  const totalOrgs = Object.values(o.organizations).reduce((a, b) => a + (b ?? 0), 0);
  const runningElections = o.elections.ACTIVE ?? 0;
  const h = health.data;

  return (
    <>
      <PageHeader kicker="Platform console" title="Overview" description="The platform at a glance. Organizations’ elections, voters and ballots are never shown here." />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Organizations" value={totalOrgs} icon="domain" helpText={`${o.organizations.ACTIVE ?? 0} active · ${o.organizations.SUSPENDED ?? 0} suspended`} />
        <StatCard label="Awaiting approval" value={o.organizations.PENDING_APPROVAL ?? 0} icon="hourglass_top" inverse={(o.organizations.PENDING_APPROVAL ?? 0) > 0} helpText="Self-registered organizations" />
        <StatCard label="Elections running now" value={runningElections} icon="how_to_vote" helpText={`${Object.values(o.elections).reduce<number>((a, b) => a + (b ?? 0), 0)} elections in total`} />
        <StatCard label="People" value={o.activeUsers} icon="group" helpText={`${o.activeMemberships} memberships · ${o.platformStaff} platform staff`} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle kicker="Queue">Pending approvals</CardTitle>
            <Link to="/platform/organizations" className="text-[0.8125rem] font-medium text-primary hover:underline">
              All organizations
            </Link>
          </CardHeader>
          {o.pendingApprovals.length === 0 ? (
            <EmptyState icon="task_alt" title="Nothing waiting" description="New self-registrations will appear here for review." />
          ) : (
            <ul className="divide-y divide-outline-variant">
              {o.pendingApprovals.map((p) => (
                <li key={p.id} className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium">{p.name}</p>
                    <p className="text-[0.8125rem] text-secondary">
                      {ORG_TYPE_LABEL[p.type]} · {p.contactEmail ?? 'no contact email'} · registered {new Date(p.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  {canManage && (
                    <div className="flex gap-2 shrink-0">
                      {STATUS_ACTIONS.PENDING_APPROVAL.map((a) => (
                        <Button key={a.to} size="sm" variant={a.danger ? 'secondary' : 'primary'} leftIcon={a.icon} onClick={() => request(p, a)}>
                          {a.label}
                        </Button>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle kicker="System">Health</CardTitle>
          </CardHeader>
          <div className="px-5 pb-4">
            {health.isError && <p className="text-[0.875rem] text-error">Health check failed: {errorMessage(health.error)}</p>}
            {h && (
              <>
                <HealthRow label="Database" ok={h.database === 'ok'} value={h.database === 'ok' ? `Reachable · ${h.databaseLatencyMs} ms` : 'Unreachable'} />
                <HealthRow label="SMS sending" ok={h.messaging.sms} value={h.messaging.sms ? 'Configured' : 'Not configured'} />
                <HealthRow label="WhatsApp sending" ok={h.messaging.whatsapp !== 'off'} value={h.messaging.whatsapp === 'off' ? 'Not configured' : h.messaging.whatsapp === 'sandbox' ? 'Sandbox' : 'Approved template'} />
                <HealthRow label="Photo storage" ok={h.storage.candidatePhotos} value={h.storage.candidatePhotos ? 'Configured' : 'Not configured'} />
                <HealthRow label="Public registration" ok value={h.publicRegistration ? 'Open' : 'Closed'} />
                <p className="mt-3 text-[0.75rem] text-secondary tabular">
                  {h.environment} · Node {h.nodeVersion} · up {Math.floor(h.uptimeSeconds / 3600)}h {Math.floor((h.uptimeSeconds % 3600) / 60)}m
                </p>
              </>
            )}
          </div>
        </Card>
      </div>
      {modal}
    </>
  );
}
