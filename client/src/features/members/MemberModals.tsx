import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button, Field, FormError, Modal, SelectField } from '../../components/ui';
import { ORG_ROLE_LABEL, type OrgRole } from '../auth/types';
import { useAddMember } from './membersApi';

const schema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  fullName: z.string().trim().max(120).optional(),
  role: z.enum(['ORG_OWNER', 'ORG_ADMIN', 'COMMITTEE_CHAIR', 'COMMITTEE_MEMBER', 'ELECTION_OFFICER', 'AUDITOR']),
  password: z.string().optional().refine((v) => !v || v.length >= 12, 'Password must be at least 12 characters long'),
});
type FormData = z.infer<typeof schema>;

/**
 * Adds someone to this organisation. If they already have an account (perhaps in another organisation) it is linked
 * as-is; name and password are only used to create a brand-new account.
 */
export function AddMemberModal({ open, assignable, onClose, onSuccess }: { open: boolean; assignable: OrgRole[]; onClose: () => void; onSuccess: (message: string) => void }) {
  const addMember = useAddMember();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormData>({ resolver: zodResolver(schema) });

  useEffect(() => {
    if (open) {
      reset({ email: '', fullName: '', role: assignable.includes('ELECTION_OFFICER') ? 'ELECTION_OFFICER' : assignable[0], password: '' });
      setSubmitError(null);
    }
  }, [open, reset, assignable]);

  const onSubmit = async (data: FormData) => {
    setSubmitError(null);
    try {
      const { member } = await addMember.mutateAsync({
        email: data.email,
        role: data.role,
        ...(data.fullName ? { fullName: data.fullName } : {}),
        ...(data.password ? { password: data.password } : {}),
      });
      onSuccess(`${member.fullName} was added as ${ORG_ROLE_LABEL[member.role]}.`);
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.');
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Add member" description="Roles apply to this organization only.">
      <form className="space-y-5" onSubmit={handleSubmit(onSubmit)} noValidate>
        <Field label="Email address" type="email" error={errors.email?.message} {...register('email')} />
        <SelectField label="Role" error={errors.role?.message} {...register('role')}>
          {assignable.map((r) => (
            <option key={r} value={r}>
              {ORG_ROLE_LABEL[r]}
            </option>
          ))}
        </SelectField>
        <div className="rounded-xl border border-outline-variant p-4 space-y-4">
          <p className="text-[0.8125rem] text-secondary">Only needed if this person has no account yet. An existing account is linked unchanged.</p>
          <Field label="Full name" error={errors.fullName?.message} {...register('fullName')} />
          <Field label="Initial password" type="password" hint="At least 12 characters. Share it with them directly." error={errors.password?.message} {...register('password')} />
        </div>
        <FormError message={submitError} />
        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={isSubmitting}>
            Add member
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Sets a new password and signs them out everywhere. The server refuses accounts that are also used outside this organization. */
export function ResetPasswordModal({ open, fullName, loading, onClose, onConfirm }: { open: boolean; fullName: string; loading?: boolean; onClose: () => void; onConfirm: (password: string) => void }) {
  const [password, setPassword] = useState('');
  const handleClose = () => {
    setPassword('');
    onClose();
  };
  return (
    <Modal open={open} onClose={handleClose} title={`Reset password — ${fullName}`}>
      <div className="space-y-5">
        <p className="text-body-md text-secondary">This immediately replaces their password and signs them out everywhere. Share the new password with them directly.</p>
        <Field label="New password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} hint="At least 12 characters." />
        <div className="flex justify-end gap-3 pt-2">
          <Button variant="secondary" onClick={handleClose}>
            Cancel
          </Button>
          <Button variant="danger" disabled={password.length < 12} loading={loading} onClick={() => onConfirm(password)}>
            Reset password
          </Button>
        </div>
      </div>
    </Modal>
  );
}
