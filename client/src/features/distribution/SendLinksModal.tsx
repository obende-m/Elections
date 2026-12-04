import { useEffect, useState } from 'react';
import { Badge, Button, FormError, Modal, useToast } from '../../components/ui';
import { CHANNEL_LABEL, distributionApi, useChannels, useCreateCampaign, type Audience, type Channel, type Preview } from './distributionApi';

const AUDIENCES: { value: Exclude<Audience, 'SELECTED'>; title: string; body: string }[] = [
  { value: 'NOT_SENT', title: 'Everyone who has not received a link yet', body: 'Active voters who have not voted and whose current link has not been delivered.' },
  { value: 'NOT_VOTED', title: 'Reminder to everyone who has not voted', body: 'A fresh link for every active voter who has not voted. It replaces their earlier link.' },
];

/**
 * Starts a send. The platform creates each voter's link at the moment it sends it, and you never see it:
 * you choose who and how, review what will happen, and follow progress on the Distribution page.
 */
export function SendLinksModal({ open, onClose, voters, onQueued }: { open: boolean; onClose: () => void; voters?: { id: string; fullName: string }[]; onQueued?: () => void }) {
  const { data: channelData } = useChannels();
  const create = useCreateCampaign();
  const { toast } = useToast();
  const selected = voters && voters.length > 0;
  const [audience, setAudience] = useState<Audience>('NOT_SENT');
  const [channels, setChannels] = useState<Channel[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const available = (channelData?.channels ?? []).filter((c) => c.available).map((c) => c.channel);

  useEffect(() => {
    if (!open) return;
    setAudience(selected ? 'SELECTED' : 'NOT_SENT');
    setChannels(available.includes('SMS') ? ['SMS'] : available.slice(0, 1));
    setError(null);
    setPreview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selected, channelData]);

  const input = { audience, channels, ...(selected ? { voterIds: voters!.map((v) => v.id) } : {}) };
  const inputKey = JSON.stringify(input);

  useEffect(() => {
    if (!open || channels.length === 0) return setPreview(null);
    let cancelled = false;
    distributionApi.preview(input).then((p) => !cancelled && setPreview(p), (e) => !cancelled && setError(e instanceof Error ? e.message : 'Could not check the audience.'));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, inputKey]);

  const toggle = (c: Channel) => setChannels((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));

  const submit = async () => {
    setError(null);
    try {
      await create.mutateAsync(input);
      toast({ title: 'Sending started', description: 'Links go out in the background. Follow progress on the Distribution page.', variant: 'success' });
      onQueued?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the send.');
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={selected ? `Send voting link${voters!.length > 1 ? 's' : ''}` : 'Send voting links'} size="lg"
      description={selected ? voters!.map((v) => v.fullName).slice(0, 3).join(', ') + (voters!.length > 3 ? ` and ${voters!.length - 3} more` : '') : 'Each voter gets their own link. Nobody, including you, can see or copy it.'}>
      <div className="space-y-6">
        {!selected && (
          <fieldset className="grid gap-3">
            <legend className="eyebrow mb-1">Who</legend>
            {AUDIENCES.map((a) => (
              <label key={a.value} className={`rounded-xl border p-4 flex gap-3 cursor-pointer ${audience === a.value ? 'border-primary bg-primary/5' : 'border-outline-variant'}`}>
                <input type="radio" name="audience" className="mt-1" checked={audience === a.value} onChange={() => setAudience(a.value)} />
                <span>
                  <span className="block font-medium">{a.title}</span>
                  <span className="block text-[0.8125rem] text-secondary mt-0.5">{a.body}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}

        <fieldset>
          <legend className="eyebrow mb-2">How</legend>
          <div className="flex flex-wrap gap-2">
            {(channelData?.channels ?? []).map((c) => (
              <label key={c.channel} className={`inline-flex items-center gap-2 h-10 px-3.5 rounded-lg border text-[0.875rem] ${c.available ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'} ${channels.includes(c.channel) ? 'border-primary bg-primary/5' : 'border-outline-variant'}`}>
                <input type="checkbox" disabled={!c.available} checked={channels.includes(c.channel)} onChange={() => toggle(c.channel)} />
                {CHANNEL_LABEL[c.channel]}
                {!c.available && <span className="text-[0.75rem] text-secondary">not set up</span>}
              </label>
            ))}
          </div>
          {(() => {
            const email = channelData?.channels.find((c) => c.channel === 'EMAIL');
            if (!email) return null;
            if (!email.available && email.problem) return <p className="mt-2 text-[0.8125rem] text-secondary">Email: {email.problem}</p>;
            if (email.available && email.sender) return <p className="mt-2 text-[0.8125rem] text-secondary">Email is sent as <span className="font-medium text-on-surface-variant break-all">{email.sender}</span>.</p>;
            return null;
          })()}
          {channels.length > 1 && <p className="mt-2 text-[0.8125rem] text-secondary">Each voter gets the same new link on every chosen channel they can be reached on.</p>}
        </fieldset>

        {preview && (
          <div className="rounded-xl bg-surface-container-low border border-outline-variant p-4 space-y-2">
            <p className="font-medium">
              {preview.willSend} voter{preview.willSend === 1 ? '' : 's'} will receive a {preview.kind === 'REMINDER' ? 'reminder with a new link' : 'voting link'}
            </p>
            <div className="flex flex-wrap gap-2">
              {Object.entries(preview.byChannel).map(([c, n]) => (
                <Badge key={c} variant="outline">
                  {CHANNEL_LABEL[c as Channel]}: {n}
                </Badge>
              ))}
            </div>
            {preview.email && (preview.byChannel.EMAIL ?? 0) > 0 && preview.email.remainingToday !== null && (preview.byChannel.EMAIL ?? 0) > preview.email.remainingToday && (
              <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-[0.8125rem]">
                <strong>{preview.byChannel.EMAIL} emails</strong>, but only <strong>{preview.email.remainingToday}</strong> can go out today on this email account.
                {' '}The rest wait in the queue and go out automatically after the daily limit resets (00:00 UTC). No voter is failed and no link is created until their email can be sent.
              </p>
            )}
            {preview.email?.pausedUntil && (preview.byChannel.EMAIL ?? 0) > 0 && (
              <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-[0.8125rem]">
                Email is paused until {new Date(preview.email.pausedUntil).toLocaleString()} (the account's sending limit was reached). Emails will queue until then.
              </p>
            )}
            {Object.keys(preview.skipped).length > 0 && (
              <ul className="text-[0.8125rem] text-secondary list-disc pl-5">
                {Object.entries(preview.skipped).map(([reason, n]) => (
                  <li key={reason}>
                    {n} skipped: {reason.toLowerCase()}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <FormError message={error} />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button leftIcon="send" loading={create.isPending} disabled={!preview || preview.willSend === 0 || channels.length === 0} onClick={submit}>
            {preview ? `Send to ${preview.willSend}` : 'Send'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
