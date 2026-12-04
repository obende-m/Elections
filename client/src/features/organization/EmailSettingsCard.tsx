import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Card, CardHeader, CardTitle, Field, FormError, Icon, useToast } from '../../components/ui';
import { apiRequest } from '../../lib/apiClient';
import { orgPath } from '../../lib/workspace';

interface EmailSettings {
  mode: 'PLATFORM' | 'OWN_RESEND';
  senderName: string | null;
  replyTo: string | null;
  fromAddress: string | null;
  dailyLimit: number | null;
  apiKeyHint: string | null;
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
  webhookUrl: string | null;
  lastTest: { at: string; ok: boolean | null; error: string | null } | null;
  effective: { available: boolean; sender: string | null; problem: string | null; remainingToday: number | null; pausedUntil: string | null };
  platform: { available: boolean; address: string | null; dailyLimit: number | null; defaultSenderName: string; defaultReplyTo: string | null };
}

const KEY = ['org-email-settings'];
const RESEND_EVENTS = 'email.sent, email.delivered, email.delivery_delayed, email.bounced, email.complained, email.failed, email.suppressed';

/**
 * How this organisation's voting links are emailed: through the platform's Resend account (shown with the
 * organisation's name), or through the organisation's own Resend account and domain. Keys are write-only.
 */
export function EmailSettingsCard() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: KEY, queryFn: () => apiRequest<{ settings: EmailSettings }>(orgPath('/email-settings')) });
  const s = data?.settings;

  const [mode, setMode] = useState<EmailSettings['mode']>('PLATFORM');
  const [senderName, setSenderName] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [fromAddress, setFromAddress] = useState('');
  const [dailyLimit, setDailyLimit] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!s) return;
    setMode(s.mode);
    setSenderName(s.senderName ?? '');
    setReplyTo(s.replyTo ?? '');
    setFromAddress(s.fromAddress ?? '');
    setDailyLimit(s.dailyLimit ? String(s.dailyLimit) : '');
    setApiKey('');
    setWebhookSecret('');
  }, [s]);

  const save = useMutation({
    mutationFn: () =>
      apiRequest<{ settings: EmailSettings }>(orgPath('/email-settings'), {
        method: 'PUT',
        body: {
          mode,
          senderName,
          replyTo,
          ...(mode === 'OWN_RESEND' ? { fromAddress, dailyLimit, ...(apiKey ? { apiKey } : {}), ...(webhookSecret ? { webhookSecret } : {}) } : {}),
        },
      }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      void qc.invalidateQueries({ queryKey: ['distribution'] });
      toast({ title: 'Email settings saved', variant: 'success' });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not save.'),
  });
  const test = useMutation({
    mutationFn: () => apiRequest<{ ok: boolean; error: string | null; sentTo: string }>(orgPath('/email-settings/test'), { method: 'POST' }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: KEY });
      toast(r.ok ? { title: 'Test email sent', description: `Check ${r.sentTo}.`, variant: 'success' } : { title: 'The test email failed', description: r.error ?? undefined, variant: 'error' });
    },
    onError: (e) => toast({ title: 'Could not send a test', description: e instanceof Error ? e.message : undefined, variant: 'error' }),
  });

  if (isLoading || !s) return null;

  const onSave = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'OWN_RESEND' && !s.hasApiKey && !apiKey) return setError('Enter your Resend API key.');
    save.mutate();
  };

  const copy = (value: string) => navigator.clipboard?.writeText(value).then(() => toast({ title: 'Copied', variant: 'success' }));

  return (
    <Card>
      <CardHeader>
        <CardTitle kicker="Voting links">Email</CardTitle>
        <Badge variant={s.effective.available ? 'success' : 'neutral'} dot>
          {s.effective.available ? 'Ready' : 'Not set up'}
        </Badge>
      </CardHeader>
      <form onSubmit={onSave} className="space-y-5 px-5 py-5 sm:px-6" noValidate>
        <div className="rounded-xl border border-outline-variant bg-surface-container-low p-4 text-[0.875rem] space-y-1">
          {s.effective.available ? (
            <p>
              Voting links are emailed as <span className="font-medium break-all">{s.effective.sender}</span>.
            </p>
          ) : (
            <p className="text-on-surface-variant">{s.effective.problem}</p>
          )}
          {s.effective.remainingToday !== null && <p className="text-secondary">{s.effective.remainingToday} more can go out today; the daily limit resets at 00:00 UTC.</p>}
          {s.effective.pausedUntil && <p className="text-warning">Paused until {new Date(s.effective.pausedUntil).toLocaleString()}: the account reached its sending limit.</p>}
          {s.lastTest && (
            <p className="text-secondary">
              Last test {new Date(s.lastTest.at).toLocaleString()}: {s.lastTest.ok ? 'sent' : `failed (${s.lastTest.error ?? 'unknown error'})`}
            </p>
          )}
        </div>

        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="eyebrow mb-2">Send through</legend>
          {(
            [
              ['PLATFORM', 'The platform’s email', s.platform.available ? `Sent from ${s.platform.address} with your organisation’s name; replies come to you.${s.platform.dailyLimit ? ` Shared allowance: ${s.platform.dailyLimit} a day across all organisations.` : ''}` : 'Not available: the platform has not set up email yet.'],
              ['OWN_RESEND', 'Our own Resend account', 'From your own domain, with your own daily allowance. You need a Resend account and a verified domain.'],
            ] as const
          ).map(([value, title, text]) => (
            <label key={value} className={`flex gap-3 rounded-xl border p-4 cursor-pointer ${mode === value ? 'border-primary bg-primary/5' : 'border-outline-variant'}`}>
              <input type="radio" name="email-mode" className="mt-1" checked={mode === value} onChange={() => setMode(value)} />
              <span>
                <span className="block font-medium">{title}</span>
                <span className="block text-[0.8125rem] text-secondary">{text}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Sender name" placeholder={s.platform.defaultSenderName} hint="Shown in the voter’s inbox." value={senderName} onChange={(e) => setSenderName(e.target.value)} maxLength={64} />
          <Field label="Replies go to" type="email" placeholder={s.platform.defaultReplyTo ?? 'committee@your-organisation.org'} hint="Where a voter’s reply is delivered." value={replyTo} onChange={(e) => setReplyTo(e.target.value)} />
        </div>

        {mode === 'OWN_RESEND' && (
          <div className="space-y-5 rounded-xl border border-outline-variant p-4">
            <ol className="list-decimal pl-5 text-[0.8125rem] text-secondary space-y-1">
              <li>In Resend, add your domain and finish its DNS verification.</li>
              <li>Create an API key with <strong>Sending access</strong> (optionally limited to that domain) and paste it below.</li>
              <li>Send a test email from this page.</li>
              <li>Optional, to see delivery and bounces: add a webhook in Resend with the address below, then paste its signing secret.</li>
            </ol>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Send from address" type="email" placeholder="elections@your-domain.org" hint="Must be on your verified domain." value={fromAddress} onChange={(e) => setFromAddress(e.target.value)} />
              <Field label="Daily limit (optional)" inputMode="numeric" placeholder="100" hint="100 on Resend’s free plan. Sends wait for the reset instead of failing." value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value.replace(/\D/g, ''))} />
            </div>
            <Field
              label="Resend API key"
              type="password"
              autoComplete="off"
              placeholder={s.hasApiKey ? `Saved (${s.apiKeyHint}); leave blank to keep it` : 're_…'}
              hint="Stored encrypted. It is never shown again, to anyone."
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            {s.webhookUrl ? (
              <div className="space-y-2">
                <p className="text-[0.8125rem] font-medium text-on-surface-variant">Webhook address for Resend</p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 min-w-0 truncate rounded-lg bg-surface-container-low px-3 py-2 text-[0.8125rem]">{s.webhookUrl}</code>
                  <Button type="button" size="sm" variant="secondary" leftIcon="content_copy" onClick={() => copy(s.webhookUrl!)}>
                    Copy
                  </Button>
                </div>
                <p className="text-[0.75rem] text-secondary">Events to send: {RESEND_EVENTS}.</p>
                <Field
                  label="Webhook signing secret (optional)"
                  type="password"
                  autoComplete="off"
                  placeholder={s.hasWebhookSecret ? 'Saved; leave blank to keep it' : 'whsec_…'}
                  value={webhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                />
              </div>
            ) : (
              <p className="text-[0.8125rem] text-secondary flex gap-2">
                <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                Delivery tracking needs the server’s public address (PUBLIC_SERVER_URL); ask the platform team.
              </p>
            )}
          </div>
        )}

        {mode === 'PLATFORM' && s.mode === 'OWN_RESEND' && (
          <p className="text-[0.8125rem] text-warning">Saving removes your stored Resend key and webhook secret.</p>
        )}

        <FormError message={error} />
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-outline-variant pt-5">
          <Button type="button" variant="secondary" leftIcon="forward_to_inbox" loading={test.isPending} disabled={!s.effective.available} onClick={() => test.mutate()}>
            Send me a test
          </Button>
          <Button type="submit" loading={save.isPending}>
            Save email settings
          </Button>
        </div>
      </form>
    </Card>
  );
}
