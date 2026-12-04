import { useEffect, useState } from 'react';
import { Button, Card, CardHeader, CardTitle, Field, FormError, Icon, useToast } from '../../components/ui';
import { useUpdateElection } from './useElection';
import { useChannels } from '../distribution/distributionApi';
import type { Election, ElectionSettings } from './types';

/**
 * Voter-facing configuration of one election: how voters are labelled, what they are told, and the
 * receipt prefix. The prefix is frozen by the server once the first ballot is cast.
 */
export function ElectionSettingsCard({ election, canEdit }: { election: Election; canEdit: boolean }) {
  const { toast } = useToast();
  const update = useUpdateElection();
  const smsReady = useChannels().data?.channels.some((c) => c.channel === 'SMS' && c.available) ?? false;
  const [form, setForm] = useState<ElectionSettings>(election.settings);
  const [showGroup, setShowGroup] = useState(election.settings.voterGroupLabel !== null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setForm(election.settings);
    setShowGroup(election.settings.voterGroupLabel !== null);
  }, [election.settings]);

  const disabled = !canEdit || election.isLocked || election.status === 'CLOSED' || election.status === 'ARCHIVED';
  const set = <K extends keyof ElectionSettings>(key: K, value: ElectionSettings[K]) => setForm((f) => ({ ...f, [key]: value }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const prefix = form.receiptPrefix.trim().toUpperCase();
    if (!/^[A-Z]{2,10}$/.test(prefix)) return setError('The receipt prefix must be 2 to 10 letters.');
    if (!form.voterIdLabel.trim()) return setError('Give the voter identifier a label.');
    if (showGroup && !form.voterGroupLabel?.trim()) return setError('Give the grouping field a label, or switch it off.');
    try {
      await update.mutateAsync({
        settings: {
          ballotSecrecy: form.ballotSecrecy,
          otpMode: form.otpMode,
          receiptPrefix: prefix,
          voterIdLabel: form.voterIdLabel.trim(),
          voterGroupLabel: showGroup ? (form.voterGroupLabel ?? '').trim() : null,
          voterInstructions: form.voterInstructions?.trim() ? form.voterInstructions.trim() : null,
        },
      });
      toast({ title: 'Voter settings saved', variant: 'success' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the settings.');
    }
  };

  const example = `${(form.receiptPrefix || 'VOTE').toUpperCase()}-7KQ4-M2XP-9HTA`;

  return (
    <Card>
      <CardHeader>
        <CardTitle kicker="Voters">What voters see</CardTitle>
      </CardHeader>
      <form onSubmit={save} className="px-5 pb-5 space-y-5" noValidate>
        <fieldset className="grid gap-3 sm:grid-cols-2" disabled={disabled}>
          <legend className="text-[0.875rem] font-medium mb-2">Ballot</legend>
          {([
            ['SECRET', 'Secret ballot', 'Nobody, including the committee and the platform, can see who voted for whom. Results update in batches of at least five ballots, and fully at close.'],
            ['OPEN', 'Open ballot', 'Each vote is recorded with the voter. Only the electoral committee can see it, on the audit-logged Vote records screen.'],
          ] as const).map(([value, title, body]) => (
            <label key={value} className={`rounded-xl border p-4 flex gap-3 cursor-pointer ${form.ballotSecrecy === value ? 'border-primary bg-primary/5' : 'border-outline-variant'}`}>
              <input type="radio" name="ballotSecrecy" className="mt-1" checked={form.ballotSecrecy === value} onChange={() => set('ballotSecrecy', value)} />
              <span>
                <span className="block font-medium">{title}</span>
                <span className="block text-[0.8125rem] text-secondary mt-0.5">{body}</span>
              </span>
            </label>
          ))}
          <p className="sm:col-span-2 text-[0.75rem] text-secondary">Fixed once the first ballot is cast.</p>
        </fieldset>
        <div className="rounded-xl border border-outline-variant p-4">
          <label className="flex items-start gap-2.5 text-[0.875rem]">
            <input type="checkbox" className="mt-0.5 w-4 h-4" checked={form.otpMode === 'SMS'} disabled={disabled || (!smsReady && form.otpMode !== 'SMS')} onChange={(e) => set('otpMode', e.target.checked ? 'SMS' : 'OFF')} />
            <span>
              <span className="block font-medium">Ask voters to confirm their phone (code by SMS)</span>
              <span className="block text-[0.8125rem] text-secondary mt-0.5">
                Before the ballot opens, each voter enters a code sent to the phone number on the voter roll. Voters without a phone number on the roll cannot vote. Fixed once the first ballot is cast.
                {!smsReady && ' Not available: SMS sending is not set up on this platform.'}
              </span>
            </span>
          </label>
        </div>
        <div className="grid gap-5 md:grid-cols-2">
          <Field
            label="Voter identifier label"
            hint="What your organization calls it: membership number, student ID, staff number…"
            value={form.voterIdLabel}
            disabled={disabled}
            onChange={(e) => set('voterIdLabel', e.target.value)}
          />
          <Field
            label="Receipt prefix"
            hint={`2–10 letters. Receipts look like ${example}. Frozen once voting starts.`}
            value={form.receiptPrefix}
            disabled={disabled}
            onChange={(e) => set('receiptPrefix', e.target.value.toUpperCase())}
          />
        </div>
        <div className="rounded-xl border border-outline-variant p-4 space-y-3">
          <label className="flex items-center gap-2.5 text-[0.875rem] font-medium">
            <input type="checkbox" className="w-4 h-4 accent-[var(--color-primary)]" checked={showGroup} disabled={disabled} onChange={(e) => setShowGroup(e.target.checked)} />
            Group voters by a field (ward, class, department, parish…)
          </label>
          {showGroup && (
            <Field label="Grouping field label" placeholder="e.g. Class" value={form.voterGroupLabel ?? ''} disabled={disabled} onChange={(e) => set('voterGroupLabel', e.target.value)} />
          )}
        </div>
        <label className="block">
          <span className="block text-[0.875rem] font-medium mb-1.5">Instructions for voters (optional)</span>
          <textarea
            className="w-full min-h-[7rem] rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2.5 text-[0.9375rem] focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:opacity-60"
            maxLength={2000}
            disabled={disabled}
            value={form.voterInstructions ?? ''}
            onChange={(e) => set('voterInstructions', e.target.value)}
            placeholder="Shown to each voter before they open the ballot, e.g. how many candidates to choose, who to contact for help."
          />
        </label>
        <FormError message={error} />
        {disabled ? (
          <p className="flex items-center gap-2 text-[0.8125rem] text-secondary">
            <Icon name="lock" size={15} />
            {!canEdit ? 'View only: editing needs organization admin or electoral committee rights.' : 'This election can no longer be changed.'}
          </p>
        ) : (
          <div className="flex justify-end">
            <Button type="submit" loading={update.isPending} leftIcon="save">
              Save voter settings
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}
