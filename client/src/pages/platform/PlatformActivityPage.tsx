import { useState } from 'react';
import { Badge, Card, CardHeader, CardTitle, ErrorState, PageHeader, PageSkeleton, StatCard, errorMessage } from '../../components/ui';
import { cn } from '../../lib/cn';
import { usePlatformActivity, usePlatformMessaging, type DailyActivity, type MessagingStatus } from '../../features/platform/platformApi';

const RANGES = [7, 14, 30] as const;
const METRICS: { key: keyof Omit<DailyActivity, 'day'>; label: string }[] = [
  { key: 'ballotsCast', label: 'Ballots cast' },
  { key: 'messagesSent', label: 'Messages sent' },
  { key: 'messagesFailed', label: 'Messages failed' },
  { key: 'signIns', label: 'Sign-ins' },
  { key: 'failedSignIns', label: 'Failed sign-ins' },
  { key: 'newOrganizations', label: 'New organizations' },
  { key: 'electionsOpened', label: 'Elections opened' },
];
const CHANNEL_LABEL: Record<string, string> = { SMS: 'SMS', WHATSAPP: 'WhatsApp', EMAIL: 'Email' };
const fmt = (n: number) => n.toLocaleString();

/** A small bar chart of one daily metric. The table below it carries the same numbers for screen readers. */
function DailyBars({ series, metric }: { series: DailyActivity[]; metric: keyof Omit<DailyActivity, 'day'> }) {
  const max = Math.max(1, ...series.map((d) => d[metric]));
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return (
    <div aria-hidden="true">
      <div className="h-44 flex items-end gap-1">
        {series.map((d) => (
          <div key={d.day} className="group relative flex-1 h-full flex items-end">
            <div className="w-full rounded-t-[3px] bg-on-background group-hover:bg-primary transition-colors" style={{ height: `${d[metric] === 0 ? 1 : Math.max(4, (d[metric] / max) * 100)}%` }} />
            <span className="pointer-events-none absolute left-1/2 -translate-x-1/2 -top-1 -translate-y-full opacity-0 group-hover:opacity-100 rounded-md bg-on-background text-on-primary px-2 py-1 text-[0.75rem] whitespace-nowrap tabular">
              {fmt(d[metric])} · {day(d.day)}
            </span>
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between font-mono text-[0.625rem] uppercase text-secondary">
        <span>{day(series[0]!.day)}</span>
        <span>{day(series.at(-1)!.day)} (UTC)</span>
      </div>
    </div>
  );
}

function MessagingCard({ m }: { m: MessagingStatus }) {
  const statuses = [...new Set(m.last7Days.map((r) => r.status))].sort();
  const count = (channel: string, status: string) => m.last7Days.find((r) => r.channel === channel && r.status === status)?.count ?? 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle kicker="Messaging">Providers and delivery</CardTitle>
      </CardHeader>
      <div className="px-5 pb-5 space-y-6">
        <ul className="grid gap-3 sm:grid-cols-3">
          {m.channels.map((c) => (
            <li key={c.channel} className="rounded-xl border border-outline-variant p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{CHANNEL_LABEL[c.channel]}</span>
                <Badge variant={c.available ? 'success' : 'warning'} dot>
                  {c.available ? 'Configured' : 'Not configured'}
                </Badge>
              </div>
              <p className="mt-1 text-[0.8125rem] text-secondary">{c.provider ? `${c.provider}${c.mode ? ` · ${c.mode}` : ''}` : 'No provider'}</p>
            </li>
          ))}
        </ul>

        <div className="rounded-xl bg-surface-container-low p-4 text-[0.875rem] space-y-1">
          <p className="font-medium">Platform email (Resend)</p>
          {m.email.configured ? (
            <>
              <p className="text-secondary">
                Sends as <span className="font-mono text-on-surface-variant">{m.email.address}</span>
                {m.email.dailyLimit !== null && (
                  <>
                    {' '}· {fmt(m.email.sentToday ?? 0)} of {fmt(m.email.dailyLimit)} used today ({fmt(m.email.reserve)} kept for sign-in emails), {fmt(m.email.remainingToday ?? 0)} left for voting links
                  </>
                )}
              </p>
              {m.email.pausedUntil && <p className="text-warning">Paused until {new Date(m.email.pausedUntil).toLocaleString()}: the daily limit was reached.</p>}
            </>
          ) : (
            <p className="text-secondary">Not configured. Set EMAIL_PROVIDER, RESEND_API_KEY and EMAIL_FROM on the server.</p>
          )}
          <p className="text-secondary">{fmt(m.email.organizationsOnOwnAccount)} organization(s) send through their own Resend account.</p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-[0.875rem]">
            <caption className="text-left eyebrow mb-2">Messages in the last 7 days, by status</caption>
            <thead>
              <tr className="text-left text-secondary border-b border-outline-variant">
                <th scope="col" className="py-2 pr-4 font-medium">Channel</th>
                {statuses.map((s) => (
                  <th key={s} scope="col" className="py-2 pr-4 font-medium capitalize">
                    {s.replace(/_/g, ' ')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {m.channels.map((c) => (
                <tr key={c.channel} className="border-b border-outline-variant last:border-0">
                  <th scope="row" className="py-2 pr-4 font-medium text-left">{CHANNEL_LABEL[c.channel]}</th>
                  {statuses.map((s) => (
                    <td key={s} className="py-2 pr-4 tabular">{fmt(count(c.channel, s))}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {statuses.length === 0 && <p className="text-[0.875rem] text-secondary">No messages in the last 7 days.</p>}
        </div>

        {m.topFailures.length > 0 && (
          <div>
            <p className="eyebrow mb-2">Most common failures (7 days)</p>
            <ul className="divide-y divide-outline-variant text-[0.875rem]">
              {m.topFailures.map((f) => (
                <li key={`${f.channel}-${f.errorCode}`} className="py-2 flex justify-between gap-3">
                  <span>
                    {CHANNEL_LABEL[f.channel] ?? f.channel} · <span className="font-mono">{f.errorCode}</span>
                  </span>
                  <span className="tabular">{fmt(f.count)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}

/** Platform activity: counts across all organisations. Never voters, recipients, ballots or results. */
export function PlatformActivityPage() {
  const [days, setDays] = useState<(typeof RANGES)[number]>(14);
  const [metric, setMetric] = useState<keyof Omit<DailyActivity, 'day'>>('ballotsCast');
  const activity = usePlatformActivity(days);
  const messaging = usePlatformMessaging();

  if (activity.isLoading) return <PageSkeleton />;
  if (activity.isError || !activity.data) return <ErrorState message={errorMessage(activity.error)} onRetry={() => void activity.refetch()} />;
  const a = activity.data;
  const total = (k: keyof Omit<DailyActivity, 'day'>) => a.series.reduce((sum, d) => sum + d[k], 0);

  return (
    <>
      <PageHeader kicker="Platform console" title="Activity" description="How the platform is being used, as counts across all organizations. No voter, message or ballot is shown here." />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Elections running now" value={fmt(a.runningElectionsTotal)} icon="how_to_vote" />
        <StatCard label="Ballots, last 24 hours" value={fmt(a.last24Hours.ballotsCast)} icon="ballot" />
        <StatCard label="Messages, last 24 hours" value={fmt(a.last24Hours.messages)} icon="send" helpText={`${fmt(a.last24Hours.messagesFailed)} failed`} />
        <StatCard label="Sign-ins, last 24 hours" value={fmt(a.last24Hours.signIns)} icon="login" helpText={`${fmt(a.last24Hours.failedSignIns)} failed attempts`} inverse={a.last24Hours.failedSignIns > 50} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle kicker="Trend">Daily activity</CardTitle>
          <div className="flex gap-1" role="group" aria-label="Range">
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={days === r}
                onClick={() => setDays(r)}
                className={cn('h-8 px-3 rounded-lg text-[0.8125rem] font-medium', days === r ? 'bg-on-background text-on-primary' : 'text-on-surface-variant hover:bg-surface-container-low')}
              >
                {r} days
              </button>
            ))}
          </div>
        </CardHeader>
        <div className="px-5 pb-5 space-y-5">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Metric">
            {METRICS.map((m) => (
              <button
                key={m.key}
                type="button"
                aria-pressed={metric === m.key}
                onClick={() => setMetric(m.key)}
                className={cn('rounded-full border px-3 py-1 text-[0.8125rem]', metric === m.key ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-outline-variant text-on-surface-variant hover:border-outline')}
              >
                {m.label} · {fmt(total(m.key))}
              </button>
            ))}
          </div>
          <DailyBars series={a.series} metric={metric} />
          <details className="text-[0.8125rem]">
            <summary className="cursor-pointer text-primary font-medium">Show the numbers</summary>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full tabular">
                <thead>
                  <tr className="text-left text-secondary border-b border-outline-variant">
                    <th scope="col" className="py-1.5 pr-3 font-medium">Day (UTC)</th>
                    {METRICS.map((m) => (
                      <th key={m.key} scope="col" className="py-1.5 pr-3 font-medium">{m.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {a.series.map((d) => (
                    <tr key={d.day} className="border-b border-outline-variant last:border-0">
                      <th scope="row" className="py-1.5 pr-3 text-left font-normal">{d.day}</th>
                      {METRICS.map((m) => (
                        <td key={m.key} className="py-1.5 pr-3">{fmt(d[m.key])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </Card>

      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        {messaging.data ? <MessagingCard m={messaging.data} /> : messaging.isError ? <ErrorState message={errorMessage(messaging.error)} onRetry={() => void messaging.refetch()} /> : <PageSkeleton rows={2} />}
        <Card>
          <CardHeader>
            <CardTitle kicker="Now">Where elections are running</CardTitle>
          </CardHeader>
          {a.runningElections.length === 0 ? (
            <p className="px-5 pb-5 text-[0.875rem] text-secondary">No election is open right now.</p>
          ) : (
            <ul className="divide-y divide-outline-variant">
              {a.runningElections.map((r) => (
                <li key={r.organizationId} className="px-5 py-3 flex justify-between gap-3 text-[0.875rem]">
                  <span className="min-w-0 truncate">{r.organizationName}</span>
                  <span className="tabular text-secondary">{r.running} open</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
