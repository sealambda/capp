import { m } from "@capp/i18n/messages";
import { Button } from "@capp/ui/components/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { NativeSelect } from "@capp/ui/components/native-select";
import { Spinner } from "@capp/ui/components/spinner";
import { Textarea } from "@capp/ui/components/textarea";
import { createFormHook, createFormHookContexts, useStore } from "@tanstack/react-form";
import { useHydrated } from "@tanstack/react-router";
import { type ChangeEvent, type ComponentProps, type FormEvent, type ReactNode, useEffect, useId } from "react";
import { z } from "zod";

// Every form in the app is a TanStack Form made with `useAppForm`: its state, its validation and
// its submit button come from here, whatever its fields are.

const { fieldContext, formContext, useFieldContext, useFormContext } = createFormHookContexts();

type TextFieldProps = {
  label: string;
  /** Short hint rendered under the field. */
  description?: string;
  /** A longer text, on this many lines. */
  rows?: number;
  /** Optional transform applied as the user types (e.g. uppercasing a tax code). */
  transform?: (value: string) => string;
} & Pick<
  ComponentProps<"input">,
  "type" | "autoComplete" | "inputMode" | "placeholder" | "autoFocus" | "disabled" | "max" | "min" | "maxLength"
>;

/** A number typed in a text field, which holds it as text. */
export const wholeNumber = (min: number, max: number) =>
  z.string().refine((text) => /^\d+$/.test(text) && Number(text) >= min && Number(text) <= max, {
    error: () => m.validation_range({ min, max }),
  });

type Issue = { code?: string; minimum?: number; maximum?: number; format?: string; message?: string };

/**
 * Zod's own messages are English, and schemas shared with `@capp/core` carry no translations:
 * the common issues are translated here by code. Anything else keeps the schema's message.
 */
function issueMessage(issue: Issue | string) {
  if (typeof issue === "string") return issue;
  if (issue.code === "too_small" && issue.minimum !== undefined) {
    return issue.minimum <= 1 ? m.validation_required() : m.validation_min_length({ min: issue.minimum });
  }
  if (issue.code === "too_big" && issue.maximum !== undefined) return m.validation_max_length({ max: issue.maximum });
  if (issue.code === "invalid_format" && issue.format === "email") return m.validation_email();
  if (issue.code === "invalid_format" && issue.format === "date") return m.validation_date();
  return issue.message;
}

/** What is wrong with the field: shown once it is left, or a submit was attempted. */
function useFieldIssue(field: ReturnType<typeof useFieldContext<string>>) {
  const issue = field.state.meta.errors[0] as Issue | string | undefined;
  const attempted = useStore(field.form.store, (state) => state.submissionAttempts > 0);
  return (field.state.meta.isBlurred || attempted) && issue ? issueMessage(issue) : null;
}

/** Label + control + inline error. */
function TextField({ label, description, rows, transform, ...props }: TextFieldProps) {
  const field = useFieldContext<string>();
  const id = useId();
  const { value } = field.state;
  const error = useFieldIssue(field);
  const errorId = `${id}-error`;
  const descId = `${id}-desc`;
  const describedBy = [description ? descId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  // The page is server-rendered, so people (and password managers) can fill a field before React
  // hydrates. Adopt whatever the DOM holds instead of silently submitting an empty value.
  useEffect(() => {
    const element = document.getElementById(id);
    const typed = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : value;
    if (typed !== value) field.handleChange(typed);
  }, [id, field, value]);

  const control = {
    id,
    name: field.name,
    value,
    onBlur: field.handleBlur,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      field.handleChange(transform ? transform(event.target.value) : event.target.value),
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy,
    ...props,
  };
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {rows ? <Textarea {...control} rows={rows} /> : <Input {...control} />}
      {description && <FieldDescription id={descId}>{description}</FieldDescription>}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}

/** Label + native select + inline error; its options are the children. */
function SelectField({ label, children }: { label: string; children: ReactNode }) {
  const field = useFieldContext<string>();
  const id = useId();
  const error = useFieldIssue(field);
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <NativeSelect
        id={id}
        className="w-full"
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
      >
        {children}
      </NativeSelect>
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}

function SubmitButton({ children, ...props }: ComponentProps<typeof Button>) {
  const form = useFormContext();
  // Disabled until React has hydrated: a native submit of the server-rendered form would put the
  // field values (passwords included) in the URL.
  const hydrated = useHydrated();
  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(isSubmitting) => (
        <Button type="submit" disabled={!hydrated || isSubmitting} {...props}>
          {isSubmitting && <Spinner aria-hidden />}
          {children}
        </Button>
      )}
    </form.Subscribe>
  );
}

export const { useAppForm } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: { TextField, SelectField },
  formComponents: { SubmitButton },
});

/** `<form onSubmit={submit(form)}>`: validate and submit without a page navigation. */
export const submit = (form: { handleSubmit: () => Promise<unknown> }) => (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  event.stopPropagation();
  const element = event.currentTarget;
  // A refused submit says where: on a phone the first field in error can be a screen above the
  // button. Read a frame later, once the fields have rendered their errors.
  void form.handleSubmit().then(() =>
    requestAnimationFrame(() => {
      const invalid = element.querySelector<HTMLElement>('[aria-invalid="true"]');
      invalid?.scrollIntoView({ block: "center" });
      invalid?.focus({ preventScroll: true });
    }),
  );
};
