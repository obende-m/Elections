import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button, Field, FormError, Modal, SelectField } from '../../components/ui';
import { ORG_ROLE_DESCRIPTION, ORG_ROLE_LABEL, type OrgRole } from '../auth/types';
import { useCreateInvitation } from './membersApi';

const schema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  role: z.enum(['ORG_OWNER', 'ORG_ADMIN', 'COMMITTEE_CHAIR', 'COMMITTEE_MEMBER', 'ELECTION_OFFICER', 'AUDITOR']),
});
type FormData = z.infer<typeof schema>;

/**
 * Emails someone a one-time invitation. They choose their own password (or confirm their existing
 * account's), so nobody else ever knows it. The link goes only to their inbox; it is never shown here.
 */
export function InviteMemberModal({ open, assignable, onClose, onSuccess }: { open: boolean; assignable: OrgRole[]; onClose: () => void; onSuccess: (message: string) => void }) {
  const create = useCreateInvitation();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<FormData>({ resolver: zodResolver(schema) });
  const role = watch('role');

  useEffect(() => {
    if (open) {
      reset({ email: '', role: assignable.includes('ELECTION_OFFICER') ? 'ELECTION_OFFICER' : assignable[0] });
      setSubmitError(null);
    }
  }, [open, reset, assignable]);

  const onSubmit = async (data: FormData) => {
    setSubmitError(null);
    try {
      const { invitation } = await create.mutateAsync(data);
      onSuccess(`Invitation sent to ${invitation.email}.`);
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.');
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Invite by email" description="They get a link to join with this role. It works once and expires in 7 days.">
      <form className="space-y-5" onSubmit={handleSubmit(onSubmit)} noValidate>
        <Field label="Email address" type="email" autoComplete="off" error={errors.email?.message} {...register('email')} />
        <SelectField label="Role" error={errors.role?.message} {...register('role')}>
          {assignable.map((r) => (
            <option key={r} value={r}>
              {ORG_ROLE_LABEL[r]}
            </option>
          ))}
        </SelectField>
        {role && <p className="text-[0.8125rem] text-secondary -mt-2">{ORG_ROLE_DESCRIPTION[role]}.</p>}
        <p className="rounded-xl border border-outline-variant bg-surface-container-low p-3.5 text-[0.8125rem] text-on-surface-variant">
          If they already have an account, they confirm it with their own password. Otherwise they create one. Either way you never see or set it.
        </p>
        <FormError message={submitError} />
        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" leftIcon="send" loading={isSubmitting}>
            Send invitation
          </Button>
        </div>
      </form>
    </Modal>
  );
}
