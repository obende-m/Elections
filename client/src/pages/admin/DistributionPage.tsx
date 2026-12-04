import { useState } from 'react';
import { Badge, Button, Card, DataTable, EmptyState, Modal, PageHeader, Pagination, Tabs, useConfirm, useToast, type BadgeVariant, type DataTableColumn } from '../../components/ui';
import { SensitiveNote } from '../../components/AdminNotices';
import { useWorkspace } from '../../features/workspace/WorkspaceContext';
import { SendLinksModal } from '../../features/distribution/SendLinksModal';
import { CHANNEL_LABEL, useCampaign, useCampaigns, useCancelCampaign, useChannels, useRetryCampaign, type Campaign, type Recipient, type RecipientStatus } from '../../features/distribution/distributionApi';

const RECIPIENT_BADGE: Record<RecipientStatus, { label: string; variant: BadgeVariant }> = {
  QUEUED: { label: 'Waiting', variant: 'neutral' },
  SENDING: { label: 'Sending', variant: 'teal' },
  SENT: { label: 'Sent', variant: 'success' },
  FAILED: { label: 'Failed', variant: 'error' },
  SKIPPED: { label: 'Skipped', variant: 'outline' },
};

const MESSAGE_VARIANT = (status: string): BadgeVariant => (status === 'delivered' || status === 'read' ? 'success' : status === 'failed' || status === 'undelivered' ? 'error' : 'neutral');

/**
 * Sending voting links. You choose who and how; the platform creates each link at the moment it sends it and
 * hands it only to the SMS, WhatsApp or email provider. No screen, export or log shows a link (D-007).
 */
export function DistributionPage() {
  const { can, organization } = useWorkspace();
  const { data: channelData } = useChannels();
  const { data, isLoading } = useCampaigns();
  const [sendOpen, setSendOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const retry = useRetryCampaign();
  const cancel = useCancelCampaign();
  const confirm = useConfirm();
  const { toast } = useToast();
  const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: organization.timezone }) : '—');
  const campaigns = data?.campaigns ?? [];
  const canSend = can('distribution.send');

  const doRetry = async (c: Campaign) => {
    try {
      const { requeued } = await retry.mutateAsync(c.id);
      toast({ title: `${requeued} voter${requeued === 1 ? '' : 's'} queued again`, description: 'Each gets a fresh link.', variant: 'success' });
    } catch (err) {
      toast({ title: 'Could not retry', description: err instanceof Error ? err.message : undefined, variant: 'error' });
    }
  };
  const doCancel = async (c: Campaign) => {
    if (!(await confirm({ title: 'Stop this send?', message: 'Voters still waiting will not be sent a link. Messages already handed to the provider cannot be recalled.', confirmLabel: 'Stop sending', tone: 'danger' }))) return;
    try {
      await cancel.mutateAsync(c.id);
      toast({ title: 'Send stopped', variant: 'success' });
    } catch (err) {
      toast({ title: 'Could not stop the send', description: err instanceof Error ? err.message : undefined, variant: 'error' });
    }
  };

  return (
    <>
      <PageHeader
        kicker="Electorate"
        title="Voting link distribution"
        description="Send each voter their personal link by SMS, WhatsApp or email, and follow delivery. Links are created at send time and are never shown to anyone."
        actions={canSend ? <Button leftIcon="send" onClick={() => setSendOpen(true)}>Send voting links</Button> : undefined}
      />
      <SensitiveNote icon="lock">
        Voting links never appear on this page, in exports, in reports or in the audit trail. Sending again gives the voter a new link and stops the old one. A link that could not be delivered anywhere is cancelled immediately.
      </SensitiveNote>

      <div className="flex flex-wrap gap-2">
        {(channelData?.channels ?? []).map((c) => (
          <Badge key={c.channel} variant={c.available ? 'success' : 'neutral'} dot>
            {CHANNEL_LABEL[c.channel]}: {c.available ? `ready${c.mode ? ` (${c.mode})` : ''}` : 'not set up'}
          </Badge>
        ))}
      </div>

      {isLoading ? null : campaigns.length === 0 ? (
        <Card>
          <EmptyState icon="send" title="No links sent yet" description="Start with “Send voting links”. You will see each voter’s status here as messages go out." />
        </Card>
      ) : (
        <div className="grid gap-4">
          {campaigns.map((c) => {
            const t = c.totals;
            const done = t.SENT + t.FAILED + t.SKIPPED;
            const pct = t.total ? Math.round((done / t.total) * 100) : 100;
            return (
              <Card key={c.id} className="p-5">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{c.kind === 'REMINDER' ? 'Reminder' : c.audience === 'SELECTED' ? 'Send to selected voters' : 'Invitation'}</span>
                      <Badge variant={c.status === 'ACTIVE' ? 'teal' : c.status === 'CANCELLED' ? 'outline' : 'success'}>{c.status === 'ACTIVE' ? 'In progress' : c.status === 'CANCELLED' ? 'Stopped' : 'Finished'}</Badge>
                      {c.channels.map((ch) => (
                        <Badge key={ch} variant="outline">
                          {CHANNEL_LABEL[ch]}
                        </Badge>
                      ))}
                    </div>
                    <p className="mt-1 text-[0.8125rem] text-secondary">
                      {fmt(c.createdAt)} · by {c.createdByName ?? 'unknown'}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setDetailId(c.id)}>
                      View voters
                    </Button>
                    {canSend && t.FAILED > 0 && c.status !== 'CANCELLED' && (
                      <Button size="sm" variant="secondary" leftIcon="refresh" onClick={() => doRetry(c)}>
                        Retry {t.FAILED} failed
                      </Button>
                    )}
                    {canSend && c.status === 'ACTIVE' && (
                      <Button size="sm" variant="ghost" onClick={() => doCancel(c)}>
                        Stop
                      </Button>
                    )}
                  </div>
                </div>
                <div className="mt-4 h-2 rounded-full bg-surface-container overflow-hidden" aria-hidden="true">
                  <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                </div>
                <dl className="mt-3 grid grid-cols-3 sm:grid-cols-6 gap-2 text-[0.8125rem]">
                  {[
                    ['Voters', t.total],
                    ['Sent', t.SENT],
                    ['Delivered', t.DELIVERED],
                    ['Failed', t.FAILED],
                    ['Skipped', t.SKIPPED],
                    ['Waiting', t.QUEUED + t.SENDING],
                  ].map(([label, n]) => (
                    <div key={label as string}>
                      <dt className="text-secondary">{label}</dt>
                      <dd className="font-serif text-[1.25rem] tabular">{n}</dd>
                    </div>
                  ))}
                </dl>
              </Card>
            );
          })}
        </div>
      )}

      <SendLinksModal open={sendOpen} onClose={() => setSendOpen(false)} />
      <CampaignDrawer id={detailId} onClose={() => setDetailId(null)} fmt={fmt} />
    </>
  );
}

function CampaignDrawer({ id, onClose, fmt }: { id: string | null; onClose: () => void; fmt: (iso: string | null) => string }) {
  const [status, setStatus] = useState<RecipientStatus | 'ALL'>('ALL');
  const [page, setPage] = useState(1);
  const { data, isLoading } = useCampaign(id, status === 'ALL' ? undefined : status, page);
  const t = data?.campaign.totals;

  const columns: DataTableColumn<Recipient>[] = [
    {
      key: 'voter',
      header: 'Voter',
      render: (r) => (
        <div className="min-w-0">
          <p className="font-medium">{r.fullName}</p>
          <p className="text-[0.75rem] text-secondary font-mono">{r.membershipNumber}</p>
          <p className="text-[0.75rem] text-secondary">{[r.phone, r.email].filter(Boolean).join(' · ') || 'No contact'}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <div>
          <Badge variant={RECIPIENT_BADGE[r.status].variant}>{RECIPIENT_BADGE[r.status].label}</Badge>
          {r.deliveredAt && <Badge variant="success" className="ml-1">Delivered</Badge>}
          {r.reason && <p className="mt-1 text-[0.75rem] text-secondary max-w-[18rem]">{r.reason}</p>}
        </div>
      ),
    },
    {
      key: 'messages',
      header: 'Channels',
      hideOnMobile: true,
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          {r.messages.length === 0 ? <span className="text-secondary text-[0.8125rem]">—</span> : r.messages.map((m, i) => (
            <Badge key={i} variant={MESSAGE_VARIANT(m.status)} title={`${m.to ?? ''} · ${fmt(m.sentAt)}`}>
              {CHANNEL_LABEL[m.channel]}: {m.status}
            </Badge>
          ))}
        </div>
      ),
    },
    { key: 'attempts', header: 'Tries', align: 'right', hideOnMobile: true, render: (r) => <span className="tabular">{r.attempts}</span> },
    { key: 'last', header: 'Last attempt', hideOnMobile: true, render: (r) => <span className="text-[0.8125rem] tabular">{fmt(r.lastAttemptAt)}</span> },
  ];

  return (
    <Modal open={id !== null} onClose={onClose} variant="drawer" size="lg" title="Voters in this send" description={t ? `${t.SENT} sent · ${t.DELIVERED} delivered · ${t.FAILED} failed · ${t.SKIPPED} skipped · ${t.QUEUED + t.SENDING} waiting` : undefined}>
      <Tabs<RecipientStatus | 'ALL'>
        label="Filter by status"
        value={status}
        onChange={(v) => {
          setStatus(v);
          setPage(1);
        }}
        items={[
          { value: 'ALL', label: 'All' },
          { value: 'SENT', label: 'Sent' },
          { value: 'FAILED', label: 'Failed' },
          { value: 'SKIPPED', label: 'Skipped' },
          { value: 'QUEUED', label: 'Waiting' },
        ]}
      />
      <DataTable columns={columns} rows={data?.recipients ?? []} rowKey={(r) => r.id} label="Recipients" emptyMessage="Nobody in this view." isLoading={isLoading} />
      {data && data.total > data.pageSize && (
        <Pagination page={page} totalPages={Math.ceil(data.total / data.pageSize)} summary={`${data.total} voters`} onPageChange={setPage} />
      )}
    </Modal>
  );
}
