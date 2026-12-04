import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ActionMenu, Badge, Button, Card, DataTable, ElectionStatusBadge, Field, FormError, Modal, PageHeader, useToast, type DataTableColumn } from '../../components/ui';
import { useWorkspace } from '../../features/workspace/WorkspaceContext';
import { useDuplicateElection } from '../../features/elections/useElection';
import type { ElectionSummary } from '../../features/elections/types';
import { useWorkspaceLink } from '../../features/workspace/WorkspaceContext';

/** Every election of the current organisation: switch to one, start a new one, or reuse one as a template. */
export function ElectionsPage() {
  const { organization, elections, election: current, selectElection, openCreateElection, can } = useWorkspace();
  const navigate = useNavigate();
  const link = useWorkspaceLink();
  const [source, setSource] = useState<ElectionSummary | null>(null);

  const open = (e: ElectionSummary) => {
    selectElection(e.id);
    navigate(link('dashboard'));
  };

  const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: organization.timezone }) : '—');

  const columns: DataTableColumn<ElectionSummary>[] = [
    {
      key: 'title',
      header: 'Election',
      sortValue: (e) => e.title,
      render: (e) => (
        <button type="button" className="text-left" onClick={() => open(e)}>
          <p className="font-medium hover:underline">
            {e.title}
            {e.id === current.id && <Badge variant="outline" className="ml-2">current</Badge>}
          </p>
          <p className="text-[0.8125rem] text-secondary">{e.year}</p>
        </button>
      ),
    },
    { key: 'status', header: 'Status', sortValue: (e) => e.status, render: (e) => <ElectionStatusBadge status={e.status} locked={e.isLocked} /> },
    { key: 'window', header: 'Voting window', hideOnMobile: true, render: (e) => <span className="text-[0.8125rem] tabular">{fmt(e.startTime)} → {fmt(e.endTime)}</span> },
    { key: 'positions', header: 'Positions', align: 'right', render: (e) => <span className="tabular">{e._count.positions}</span> },
    { key: 'voters', header: 'Voters', align: 'right', render: (e) => <span className="tabular">{e._count.voters}</span> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (e) => (
        <div className="flex justify-end">
          <ActionMenu
            label={`Actions for ${e.title}`}
            items={[
              { label: 'Open', icon: 'login', onSelect: () => open(e) },
              { label: 'Duplicate as new election', icon: 'content_copy', hidden: !can('election.create'), onSelect: () => setSource(e) },
            ]}
          />
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        kicker={organization.name}
        title="Elections"
        description={`Every election run by ${organization.name}. Times are ${organization.timezone}. Duplicate a past election to reuse its positions, candidates and settings.`}
        actions={can('election.create') ? <Button leftIcon="add" onClick={openCreateElection}>New election</Button> : undefined}
      />
      <Card className="overflow-hidden">
        <DataTable columns={columns} rows={elections} rowKey={(e) => e.id} label="Elections" emptyMessage="No elections yet." />
      </Card>
      <DuplicateElectionModal source={source} onClose={() => setSource(null)} onDone={(id) => { setSource(null); selectElection(id); navigate(link('settings')); }} />
    </>
  );
}

function DuplicateElectionModal({ source, onClose, onDone }: { source: ElectionSummary | null; onClose: () => void; onDone: (id: string) => void }) {
  const { organization } = useWorkspace();
  const duplicate = useDuplicateElection();
  const { toast } = useToast();
  const [title, setTitle] = useState('');
  const [year, setYear] = useState(new Date().getFullYear());
  const [includeVoters, setIncludeVoters] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (source) {
      setTitle(`${source.title} (copy)`);
      setYear(Math.max(source.year + 1, new Date().getFullYear()));
      setIncludeVoters(false);
      setError(null);
    }
  }, [source]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!source) return;
    if (!title.trim()) return setError('Give the new election a title.');
    try {
      const { election } = await duplicate.mutateAsync({ orgId: organization.organizationId, electionId: source.id, title: title.trim(), year, includeVoters });
      toast({ title: 'Election created from a copy', description: 'It is a draft: review the schedule and settings before opening it.', variant: 'success' });
      onDone(election.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not duplicate the election.');
    }
  };

  return (
    <Modal open={source !== null} onClose={onClose} title="Duplicate election" description={source ? `Starts a new draft from “${source.title}”.` : undefined}>
      <form className="space-y-5" onSubmit={submit} noValidate>
        <Field label="New title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Field label="Year" type="number" value={year} onChange={(e) => setYear(Number(e.target.value))} />
        <label className="flex items-start gap-2.5 text-[0.875rem]">
          <input type="checkbox" className="mt-0.5 w-4 h-4" checked={includeVoters} onChange={(e) => setIncludeVoters(e.target.checked)} />
          <span>
            Copy the voter roll too
            <span className="block text-[0.8125rem] text-secondary">Voters are copied as new entries with no voting link. Nobody can vote until links are issued in the new election.</span>
          </span>
        </label>
        <p className="text-[0.8125rem] text-secondary">Copied: description, settings, positions and candidates. Never copied: voting links, votes, results or the audit trail.</p>
        <FormError message={error} />
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={duplicate.isPending} leftIcon="content_copy">
            Duplicate
          </Button>
        </div>
      </form>
    </Modal>
  );
}
