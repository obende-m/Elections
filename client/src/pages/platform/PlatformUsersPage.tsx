import { useEffect, useState } from 'react';
import { Badge, Button, Card, DataTable, Field, FormError, Modal, PageHeader, Pagination, SearchInput, SelectField, useToast, type DataTableColumn } from '../../components/ui';
import { useAuth } from '../../features/auth/AuthContext';
import { ORG_ROLE_LABEL, type OrgRole } from '../../features/auth/types';
import { PLATFORM_ROLE_LABEL, usePlatformUsers, useSetUserActive, type PlatformUser } from '../../features/platform/platformApi';

const PAGE_SIZE = 25;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Every account on the platform (super admins only). Deactivating an account signs the person out
 * everywhere; their memberships are kept, so reactivating restores the same access. Nothing here opens
 * an organisation's elections.
 */
export function PlatformUsersPage() {
  const { user: me } = useAuth();
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'' | 'active' | 'inactive'>('');
  const [page, setPage] = useState(1);
  const debounced = useDebounced(search, 300);
  useEffect(() => setPage(1), [debounced, status]);
  const { data, isLoading, isError, error, refetch } = usePlatformUsers({ search: debounced, status, page, pageSize: PAGE_SIZE });
  const setActive = useSetUserActive();
  const [target, setTarget] = useState<PlatformUser | null>(null);
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const apply = async (u: PlatformUser, isActive: boolean, why?: string) => {
    try {
      await setActive.mutateAsync({ id: u.id, isActive, reason: why });
      toast({ title: isActive ? `${u.fullName} can sign in again` : `${u.fullName} is deactivated and signed out`, variant: 'success' });
      return true;
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Something went wrong.');
      toast({ title: 'Could not change the account', description: err instanceof Error ? err.message : undefined, variant: 'error' });
      return false;
    }
  };

  const columns: DataTableColumn<PlatformUser>[] = [
    {
      key: 'person',
      header: 'Person',
      render: (u) => (
        <div className="min-w-0">
          <p className="font-medium">
            {u.fullName}
            {u.id === me?.id && <span className="ml-2 text-[0.75rem] text-secondary">(you)</span>}
          </p>
          <p className="text-[0.8125rem] text-secondary break-all">{u.email}</p>
        </div>
      ),
    },
    {
      key: 'access',
      header: 'Access',
      render: (u) => (
        <div className="space-y-1 text-[0.8125rem]">
          {u.platformRole && <Badge variant="teal">{PLATFORM_ROLE_LABEL[u.platformRole]}</Badge>}
          {u.memberships.length === 0 && !u.platformRole && <span className="text-secondary">No organization</span>}
          {u.memberships.map((m) => (
            <p key={m.organizationId}>
              {m.organizationName} <span className="text-secondary">· {ORG_ROLE_LABEL[m.role as OrgRole] ?? m.role}{m.status !== 'ACTIVE' ? ' (suspended)' : ''}</span>
            </p>
          ))}
        </div>
      ),
    },
    {
      key: 'last',
      header: 'Last sign-in',
      render: (u) => <span className="text-[0.8125rem] text-secondary tabular">{u.lastSignInAt ? new Date(u.lastSignInAt).toLocaleString() : 'Never'}</span>,
    },
    { key: 'status', header: 'Account', render: (u) => <Badge variant={u.isActive ? 'success' : 'neutral'} dot>{u.isActive ? 'Active' : 'Deactivated'}</Badge> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (u) =>
        u.id === me?.id ? null : u.isActive ? (
          <Button size="sm" variant="ghost" leftIcon="block" onClick={() => { setFormError(null); setReason(''); setTarget(u); }}>
            Deactivate
          </Button>
        ) : (
          <Button size="sm" variant="secondary" leftIcon="check_circle" loading={setActive.isPending && setActive.variables?.id === u.id} onClick={() => void apply(u, true)}>
            Reactivate
          </Button>
        ),
    },
  ];

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <>
      <PageHeader kicker="Platform console" title="Users" description="Every account on the platform. Use this for compromised or abusive accounts; organizations manage their own members." />
      <Card className="overflow-hidden">
        <div className="px-5 py-4 grid gap-3 sm:grid-cols-[1fr_12rem] border-b border-outline-variant">
          <SearchInput value={search} onChange={setSearch} label="Search by name or email" placeholder="Search by name or email…" />
          <SelectField aria-label="Account status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="">All accounts</option>
            <option value="active">Active</option>
            <option value="inactive">Deactivated</option>
          </SelectField>
        </div>
        <DataTable columns={columns} rows={data?.users ?? []} rowKey={(u) => u.id} label="Users" emptyMessage="No accounts match." isLoading={isLoading} error={isError ? error : undefined} onRetry={() => refetch()} />
        {data && data.total > PAGE_SIZE && (
          <div className="px-5 py-3 border-t border-outline-variant">
            <Pagination page={page} totalPages={totalPages} summary={`${data.total.toLocaleString()} accounts`} onPageChange={setPage} />
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(target)}
        onClose={() => setTarget(null)}
        title={target ? `Deactivate ${target.fullName}?` : undefined}
        description="They are signed out everywhere at once and cannot sign in until reactivated. Their organization memberships are kept."
        footer={
          <>
            <Button variant="ghost" onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={setActive.isPending}
              onClick={async () => {
                if (target && (await apply(target, false, reason.trim() || undefined))) setTarget(null);
              }}
            >
              Deactivate
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {target && target.memberships.length > 0 && (
            <p className="text-[0.875rem] text-secondary">Member of: {target.memberships.map((m) => m.organizationName).join(', ')}.</p>
          )}
          <Field label="Reason (recorded in the platform audit)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          <FormError message={formError} />
        </div>
      </Modal>
    </>
  );
}
