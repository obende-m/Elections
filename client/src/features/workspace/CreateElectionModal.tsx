import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Field, FormError, Modal } from '../../components/ui';
import { electionsApi } from '../elections/electionsApi';

const schema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(160),
  year: z.coerce.number().int().min(2000).max(2200),
  description: z.string().trim().max(2000).optional(),
});
type FormData = z.output<typeof schema>;
type FormInput = z.input<typeof schema>;

/** Creates a DRAFT election in the given organisation. Schedule, ballot and voters are set up afterwards. */
export function CreateElectionModal({ open, orgId, onClose, onCreated }: { open: boolean; orgId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const queryClient = useQueryClient();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormInput, unknown, FormData>({ resolver: zodResolver(schema), defaultValues: { year: new Date().getFullYear() } });

  useEffect(() => {
    if (open) {
      reset({ title: '', year: new Date().getFullYear(), description: '' });
      setSubmitError(null);
    }
  }, [open, reset]);

  const onSubmit = async (data: FormData) => {
    setSubmitError(null);
    try {
      const { election } = await electionsApi.create(orgId, data);
      await queryClient.invalidateQueries({ queryKey: ['org-elections', orgId] });
      onCreated(election.id);
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.');
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="New election" description="It starts as a draft: nothing is visible to voters until it is opened.">
      <form className="space-y-5" onSubmit={handleSubmit(onSubmit)} noValidate>
        <Field label="Title" placeholder="e.g. 2027 General Election" error={errors.title?.message} {...register('title')} />
        <Field label="Year" type="number" error={errors.year?.message} {...register('year')} />
        <Field label="Description (optional)" error={errors.description?.message} {...register('description')} />
        <FormError message={submitError} />
        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={isSubmitting}>
            Create election
          </Button>
        </div>
      </form>
    </Modal>
  );
}
