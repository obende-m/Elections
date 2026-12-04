import { useState } from 'react';
import { useConfirm, useToast } from '../../components/ui';
import { LockReasonModal } from '../elections/LockReasonModal';
import { ORG_STATUS_LABEL, STATUS_ACTIONS, useSetOrganizationStatus } from './platformApi';
import type { OrganizationStatus } from '../auth/types';

type Action = (typeof STATUS_ACTIONS)[OrganizationStatus][number];

const CONSEQUENCE: Partial<Record<OrganizationStatus, string>> = {
  ACTIVE: 'Its members regain their workspace and its elections accept voters again.',
  SUSPENDED: 'Its members keep read access to the profile only, and every voting link stops working until it is reactivated. Nothing is deleted.',
  REJECTED: 'The registration is declined. The owner can see the status and your reason.',
  ARCHIVED: 'The organization is retired permanently. Its records are kept.',
};

/** Approve / reject / suspend / reactivate / archive, with a confirmation or a required reason (written to the audit trail). */
export function useStatusAction() {
  const confirm = useConfirm();
  const { toast } = useToast();
  const setStatus = useSetOrganizationStatus();
  const [pending, setPending] = useState<{ org: { id: string; name: string }; action: Action } | null>(null);

  const run = async (org: { id: string; name: string }, action: Action, reason?: string) => {
    try {
      await setStatus.mutateAsync({ id: org.id, status: action.to, reason });
      toast({ title: `${org.name}: ${ORG_STATUS_LABEL[action.to].toLowerCase()}`, variant: 'success' });
      setPending(null);
    } catch (err) {
      toast({ title: `Could not ${action.label.toLowerCase()}`, description: err instanceof Error ? err.message : undefined, variant: 'error' });
    }
  };

  const request = async (org: { id: string; name: string }, action: Action) => {
    if (action.needsReason) return setPending({ org, action });
    if (await confirm({ title: `${action.label} ${org.name}?`, message: CONSEQUENCE[action.to], confirmLabel: action.label })) await run(org, action);
  };

  const modal = (
    <LockReasonModal
      open={pending !== null}
      title={pending ? `${pending.action.label} ${pending.org.name}` : ''}
      actionLabel={pending?.action.label ?? ''}
      minLength={5}
      helperText={`${pending ? (CONSEQUENCE[pending.action.to] ?? '') : ''} Your reason is recorded in the audit trail and shown to the organization.`}
      loading={setStatus.isPending}
      onClose={() => setPending(null)}
      onConfirm={(reason) => (pending ? run(pending.org, pending.action, reason) : undefined)}
    />
  );

  return { request, modal };
}
