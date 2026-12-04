import { useState } from 'react';
import { Card, DataTable, PageHeader, Pagination, type DataTableColumn } from '../../components/ui';
import { SensitiveNote } from '../../components/AdminNotices';
import { usePlatformAudit, type PlatformAuditEntry } from '../../features/platform/platformApi';

const PAGE_SIZE = 50;

/** Platform-level events and what the platform did to organizations. Organization-internal activity is not part of this trail. */
export function PlatformAuditPage() {
  const [page, setPage] = useState(1);
  const { data, isLoading, isError, error, refetch } = usePlatformAudit(page, PAGE_SIZE);
  const columns: DataTableColumn<PlatformAuditEntry>[] = [
    { key: 'time', header: 'When', render: (e) => <span className="tabular text-[0.8125rem]">{new Date(e.timestamp).toLocaleString()}</span> },
    { key: 'action', header: 'Event', render: (e) => <span className="font-mono text-[0.75rem]">{e.action}</span> },
    { key: 'actor', header: 'By', render: (e) => <span className="text-[0.875rem]">{e.actorName ?? (e.actorRole === 'VOTER' ? 'Voter (anonymous)' : 'System')}{e.actorRole && e.actorRole !== 'VOTER' ? <span className="block text-[0.75rem] text-secondary">{e.actorRole}</span> : null}</span> },
    { key: 'org', header: 'Organization', hideOnMobile: true, render: (e) => <span className="text-[0.875rem]">{e.organizationName ?? '—'}</span> },
    { key: 'ip', header: 'IP', hideOnMobile: true, render: (e) => <span className="font-mono text-[0.75rem] text-secondary">{e.ipAddress ?? '—'}</span> },
  ];
  const totalPages = data ? Math.ceil(data.total / PAGE_SIZE) : 1;
  return (
    <>
      <PageHeader kicker="Platform console" title="Platform audit" description="Sign-ins, platform role changes, unknown voting-link probes, and every approval, suspension or archive the platform performed." />
      <SensitiveNote>Each organization’s own trail (voters, ballots, members) stays inside that organization and is not shown here.</SensitiveNote>
      <Card className="overflow-hidden">
        <DataTable columns={columns} rows={data?.entries ?? []} rowKey={(e) => e.id} label="Platform audit trail" emptyMessage="No platform events yet." isLoading={isLoading} error={isError ? error : undefined} onRetry={() => refetch()} />
        {data && data.total > PAGE_SIZE && <Pagination page={page} totalPages={totalPages} summary={`${data.total.toLocaleString()} events`} onPageChange={setPage} />}
      </Card>
    </>
  );
}
