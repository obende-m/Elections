import { Icon } from '../../components/ui';
import type { ElectionAnalytics } from './types';

/** Explains, on Results and the Dashboard, why candidate totals in a secret election lag behind turnout. */
export function SecretBallotNotice({ analytics }: { analytics: ElectionAnalytics | undefined }) {
  if (analytics?.ballotSecrecy !== 'SECRET') return null;
  const pending = analytics.pendingBallots ?? 0;
  return (
    <div role="note" className="flex items-start gap-3 rounded-xl border border-outline-variant bg-surface-container-low px-4 py-3">
      <Icon name="lock" size={17} className="text-secondary shrink-0 mt-0.5" />
      <p className="text-[0.875rem] text-on-surface-variant">
        <strong>Secret ballot.</strong> Ballots are sealed and counted anonymously in batches of at least five, so no vote can be traced to a voter.
        {pending > 0
          ? ` ${pending} ballot${pending === 1 ? ' is' : 's are'} cast but not yet counted: they are included in turnout now and in the candidate totals at the next batch or when the election closes.`
          : ' Every ballot cast so far is included in the totals.'}
      </p>
    </div>
  );
}
