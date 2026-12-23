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
  DialogTrigger,
} from "@capp/ui/components/dialog";
import { FieldGroup } from "@capp/ui/components/field";
import { z } from "zod";
import { submit, useAppForm } from "./form.tsx";

/** The button of an action that takes a lot with it: it says what goes, and has the name typed first. */
export function ConfirmByName({
  name,
  action,
  title,
  warning,
  onConfirm,
}: {
  name: string;
  action: string;
  title: string;
  warning: string;
  /** Says by itself what went wrong; when it goes well, it leaves the page. */
  onConfirm: () => Promise<void>;
}) {
  const form = useAppForm({
    defaultValues: { name: "" },
    validators: {
      onChange: z.object({
        name: z
          .string()
          .trim()
          .refine((value) => value === name.trim(), { error: () => m.org_delete_mismatch({ name }) }),
      }),
    },
    onSubmit: onConfirm,
  });

  return (
    <Dialog onOpenChange={(open) => !open && form.reset()}>
      <DialogTrigger render={<Button variant="destructive" />}>{action}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{warning}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit(form)} noValidate>
          <FieldGroup>
            <form.AppField name="name">
              {(field) => <field.TextField label={m.org_delete_confirm_label({ name })} autoComplete="off" autoFocus />}
            </form.AppField>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>{m.cancel()}</DialogClose>
              <form.AppForm>
                <form.SubmitButton variant="destructive">{action}</form.SubmitButton>
              </form.AppForm>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
