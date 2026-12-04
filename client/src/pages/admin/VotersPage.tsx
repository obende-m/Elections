import { useEffect, useState } from 'react';
import { ActionMenu, Badge, Button, Card, DataTable, PageHeader, Pagination, SearchInput, Tabs, useConfirm, useToast, type DataTableColumn, type MenuItem } from '../../components/ui';
import { useDeleteVoter, useRevokeToken, useSetVoterActive, useVotersList } from '../../features/voters/useVoters';
import { votersApi } from '../../features/voters/votersApi';
import { SendLinksModal } from '../../features/distribution/SendLinksModal';
import { VoterFormModal } from '../../features/voters/VoterFormModal';
import { ImportVotersModal } from '../../features/voters/ImportVotersModal';
import { useCurrentElection, useElectionSettings } from '../../features/elections/useElection';
import { useWorkspace } from '../../features/workspace/WorkspaceContext';
import { LockBanner } from '../../features/elections/LockBanner';
import type { Voter } from '../../features/voters/types';

type BadgeVariant = 'neutral' | 'gold' | 'success' | 'error' | 'teal';

/** A link only counts as "sent" once a provider accepted it (a failed message does not count). */
function statusOf(v: Voter): { label: string; variant: BadgeVariant } {
  switch (v.votingStatus) {
    case 'NOT_ISSUED':
      return { label: 'No link', variant: 'neutral' };
    case 'ISSUED':
      return v.linkSentAt ? { label: 'Link sent', variant: 'gold' } : { label: 'Not sent yet', variant: 'teal' };
    case 'VOTED':
      return { label: 'Voted', variant: 'success' };
    case 'REVOKED':
      return { label: 'Revoked', variant: 'error' };
  }
}

const SENT_VIA: Record<NonNullable<Voter['linkSentVia']>, string> = { SMS: 'by SMS', WHATSAPP: 'by WhatsApp', EMAIL: 'by email', MY_SMS: 'from an admin phone' };

function sentNote(v: Voter, timeZone: string): string | null {
  if (v.votingStatus !== 'ISSUED' || !v.linkSentAt || !v.linkSentVia) return null;
  const when = new Date(v.linkSentAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone });
  return `${SENT_VIA[v.linkSentVia]} · ${when}`;
}

type Tab = 'all' | 'NOT_ISSUED' | 'NOT_SENT' | 'SENT' | 'VOTED' | 'REVOKED' | 'inactive';
const PAGE_SIZE = 20;

/** Debounce a fast-changing value (search box) so we don't refetch on every keystroke. */
function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function VotersPage() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search);
  const [tab, setTab] = useState<Tab>('all');
  const [page, setPage] = useState(1);
  const [formVoter, setFormVoter] = useState<Voter | null | undefined>(undefined);
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [sendTo, setSendTo] = useState<Voter[] | null>(null);

  useEffect(() => setPage(1), [debouncedSearch, tab]);

  const query = {
    search: debouncedSearch || undefined,
    status: tab === 'inactive' ? ('inactive' as const) : ('all' as const),
    votingStatus: tab === 'NOT_ISSUED' || tab === 'VOTED' || tab === 'REVOKED' ? tab : undefined,
    sent: tab === 'SENT' ? ('yes' as const) : tab === 'NOT_SENT' ? ('no' as const) : undefined,
    page,
    pageSize: PAGE_SIZE,
  };
  const { data, isLoading, isError, error, refetch, isFetching } = useVotersList(query);
  const { data: electionData } = useCurrentElection();
  const election = electionData?.election;
  const isLocked = election?.isLocked ?? false;
  const { organization, can } = useWorkspace();
  const settings = useElectionSettings();
  const canSend = can('distribution.send');

  const setActive = useSetVoterActive();
  const deleteVoter = useDeleteVoter();
  const revokeToken = useRevokeToken();
  const attempt = async (failureTitle: string, action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      toast({ title: failureTitle, description: err instanceof Error ? err.message : undefined, variant: 'error' });
    }
  };

  const toggleActive = (v: Voter) =>
    attempt('Could not update voter', async () => {
      await setActive.mutateAsync({ id: v.id, isActive: !v.isActive });
      toast({ title: v.isActive ? 'Voter deactivated' : 'Voter activated', description: v.fullName, variant: 'success' });
    });

  const remove = async (v: Voter) => {
    if (!(await confirm({ title: `Delete ${v.fullName}?`, message: 'They will be removed from the voter roll. This cannot be undone.', confirmLabel: 'Delete voter', tone: 'danger' }))) return;
    await attempt('Could not delete voter', async () => {
      await deleteVoter.mutateAsync(v.id);
      toast({ title: 'Voter deleted', description: `${v.fullName} was removed from the roll.`, variant: 'success' });
    });
  };

  const revoke = async (v: Voter) => {
    if (!(await confirm({ title: 'Revoke voting link?', message: `${v.fullName} will not be able to vote until they are sent a new link.`, confirmLabel: 'Revoke link', tone: 'danger' }))) return;
    await attempt('Could not revoke link', async () => {
      await revokeToken.mutateAsync(v.id);
      toast({ title: 'Voting link revoked', variant: 'success' });
    });
  };

  const exportList = async () => {
    setExporting(true);
    try {
      await attempt('Could not export the voter list', () => votersApi.exportVoters(query));
    } finally {
      setExporting(false);
    }
  };

  const columns: DataTableColumn<Voter>[] = [
    {
      key: 'voter',
      header: 'Member',
      sortValue: (v) => v.fullName,
      render: (v) => (
        <div className="min-w-0">
          <p className="font-medium">{v.fullName}</p>
          <p className="font-mono text-[0.75rem] text-secondary">{v.membershipNumber}</p>
        </div>
      ),
    },
    ...(settings.voterGroupLabel
      ? [{ key: 'ward', header: settings.voterGroupLabel, hideOnMobile: true, sortValue: (v: Voter) => v.ward ?? '', render: (v: Voter) => <span className="text-on-surface-variant">{v.ward || '—'}</span> }]
      : []),
    {
      key: 'contact',
      header: 'Contact',
      hideOnMobile: true,
      render: (v) => (
        <div className="text-[0.8125rem] leading-snug">
          <p className="truncate max-w-[14rem]">{v.email || '—'}</p>
          <p className="text-secondary">{v.phone || ''}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Voting',
      sortValue: (v) => v.votingStatus,
      render: (v) => {
        const s = statusOf(v);
        const note = sentNote(v, organization.timezone);
        return (
          <div>
            <div className="flex flex-wrap gap-1.5">
              <Badge variant={s.variant} dot>
                {s.label}
              </Badge>
              {!v.isActive && <Badge variant="outline">Inactive</Badge>}
            </div>
            {note && <p className="mt-1 text-[0.75rem] text-secondary">{note}</p>}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (v) => {
        const items: MenuItem[] = [
          { label: v.linkSentAt ? 'Send link again (new link)' : 'Send voting link', icon: 'send', hidden: !canSend || v.votingStatus === 'VOTED' || !v.isActive, disabled: isLocked, onSelect: () => setSendTo([v]) },
          { label: 'Edit details', icon: 'edit', disabled: isLocked, onSelect: () => setFormVoter(v) },
          { label: v.isActive ? 'Deactivate' : 'Activate', icon: v.isActive ? 'block' : 'check_circle', disabled: isLocked, onSelect: () => toggleActive(v) },
          { label: 'Revoke link', icon: 'link_off', tone: 'danger', hidden: v.votingStatus !== 'ISSUED', disabled: isLocked, onSelect: () => revoke(v) },
          { label: 'Delete voter', icon: 'delete', tone: 'danger', hidden: v.votingStatus !== 'NOT_ISSUED', disabled: isLocked, onSelect: () => remove(v) },
        ];
        return (
          <div className="flex items-center justify-end gap-1">
            {canSend && v.isActive && v.votingStatus !== 'VOTED' && (
              <button
                type="button"
                disabled={isLocked}
                onClick={() => setSendTo([v])}
                className="hidden sm:inline-flex h-8 px-2.5 rounded-lg text-[0.8125rem] font-medium text-primary hover:bg-primary-soft items-center gap-1 disabled:opacity-40"
              >
                {v.linkSentAt ? 'Send again' : 'Send link'}
              </button>
            )}
            <ActionMenu label={`Actions for ${v.fullName}`} items={items} />
          </div>
        );
      },
    },
  ];

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      {election && <LockBanner election={election} />}
      <PageHeader
        kicker="Electorate"
        title="Voters"
        description="The voter roll for this election. Voting links are sent from Distribution and are never shown to anyone."
        actions={
          <>
            <Button variant="secondary" leftIcon="upload_file" disabled={isLocked} onClick={() => setImportOpen(true)}>
              Import
            </Button>
            <Button leftIcon="add" disabled={isLocked} onClick={() => setFormVoter(null)}>
              Add voter
            </Button>
          </>
        }
      />

      <Card className="overflow-hidden">
        <div className="px-5 sm:px-6 pt-2">
          <Tabs<Tab>
            label="Filter voters"
            value={tab}
            onChange={setTab}
            items={[
              { value: 'all', label: 'All' },
              { value: 'NOT_ISSUED', label: 'No link' },
              { value: 'NOT_SENT', label: 'Not sent yet' },
              { value: 'SENT', label: 'Link sent' },
              { value: 'VOTED', label: 'Voted' },
              { value: 'REVOKED', label: 'Revoked' },
              { value: 'inactive', label: 'Inactive' },
            ]}
          />
        </div>
        <div className="px-5 sm:px-6 py-4 border-b border-outline-variant flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
          <SearchInput value={search} onChange={setSearch} label="Search voters" placeholder="Name, membership no. or email…" className="w-full sm:max-w-md" />
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" leftIcon="download" loading={exporting} onClick={exportList}>
              Export CSV
            </Button>
          </div>
        </div>
        <DataTable
          columns={columns}
          rows={data?.voters ?? []}
          rowKey={(v) => v.id}
          label="Voters"
          emptyMessage={search || tab !== 'all' ? 'No voters match this view.' : 'No voters yet — add a voter or import a roll.'}
          isLoading={isLoading}
          error={isError ? error : undefined}
          onRetry={() => refetch()}
        />
        <Pagination
          page={page}
          totalPages={totalPages}
          summary={total === 0 ? (isFetching ? 'Loading…' : 'No voters') : `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, total)} of ${total} voters`}
          onPageChange={setPage}
        />
      </Card>

      <VoterFormModal open={formVoter !== undefined} voter={formVoter} onClose={() => setFormVoter(undefined)} onSuccess={(m) => toast({ title: m, variant: 'success' })} />
      <ImportVotersModal open={importOpen} onClose={() => setImportOpen(false)} />
      <SendLinksModal open={sendTo !== null} voters={sendTo ?? undefined} onClose={() => setSendTo(null)} />
    </>
  );
}
