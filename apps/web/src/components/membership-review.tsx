import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@capp/ui/components/dialog";
import { FieldGroup } from "@capp/ui/components/field";
import { X } from "lucide-react";
import { z } from "zod";
import { submit, useAppForm } from "~/components/form.tsx";

export type CardCatalogItem = { code: string; name: string; federationPartyCode?: string | null };

export const matchSearch = (query: string, ...parts: (string | null | undefined)[]) => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return parts.some((part) => part?.toLowerCase().includes(needle));
};

const rejectReasonSchema = z.object({
  reason: z.string().trim().min(1).max(500),
});

export function RejectDialog({
  open,
  onOpenChange,
  title,
  description,
  isPending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  isPending: boolean;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const form = useAppForm({
    defaultValues: { reason: "" },
    validators: { onChange: rejectReasonSchema },
    onSubmit: async ({ value, formApi }) => {
      await onConfirm(value.reason.trim());
      formApi.reset();
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit(form)} noValidate>
          <FieldGroup>
            <form.AppField name="reason">
              {(field) => <field.TextField label={m.mem_reject_reason()} rows={3} />}
            </form.AppField>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>{m.cancel()}</DialogClose>
              <form.AppForm>
                <form.SubmitButton variant="destructive" disabled={isPending}>
                  <X aria-hidden /> {m.mem_reject()}
                </form.SubmitButton>
              </form.AppForm>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
