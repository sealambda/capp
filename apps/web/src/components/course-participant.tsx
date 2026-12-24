import { formatCents } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Field, FieldError, FieldLabel } from "@capp/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@capp/ui/components/native-select";
import { useId } from "react";
import { z } from "zod";
import { MoneyField, PartyPicker } from "~/components/bookkeeping.tsx";
import { type Course, courseCents, type Price } from "~/lib/courses.ts";

/** One person being put on a course: who, which variant, and a price of their own if they have one. */
export const participantSchema = z.object({
  partyId: z.string().min(1),
  variant: z.string(),
  priceCents: z.number().optional(),
});

type Participant = z.input<typeof participantSchema>;

export const newParticipant: Participant = { partyId: "", variant: "" };

export function ParticipantFields({
  orgSlug,
  course,
  prices,
  value,
  onChange,
  attempted,
}: {
  orgSlug: string;
  course: Omit<Parameters<typeof courseCents>[1], "variants"> & Pick<Course, "variants">;
  prices: Price[];
  value: Participant;
  /** Takes the change, not the result: a person is added while the other fields can still change. */
  onChange: (change: (row: Participant) => Participant) => void;
  attempted: boolean;
}) {
  const variantId = useId();
  const nobody = attempted && !value.partyId;
  return (
    <>
      <div className="flex flex-col gap-2">
        <PartyPicker
          orgSlug={orgSlug}
          label={m.bk_field_member()}
          value={value.partyId || undefined}
          onChange={(partyId = "") => onChange((row) => ({ ...row, partyId }))}
          canAdd
          invalid={nobody}
        />
        {nobody && <FieldError>{m.bk_missing_person()}</FieldError>}
      </div>
      {course.variants.length > 0 && (
        <Field>
          <FieldLabel htmlFor={variantId}>{m.crs_variant_optional()}</FieldLabel>
          <NativeSelect
            id={variantId}
            className="w-full"
            value={value.variant}
            onChange={(event) => {
              const variant = event.target.value;
              onChange((row) => ({ ...row, variant }));
            }}
          >
            <NativeSelectOption value="">{m.bk_choose()}</NativeSelectOption>
            {course.variants.map(({ code, name }) => {
              const cents = courseCents(prices, course, code);
              return (
                <NativeSelectOption key={code} value={code}>
                  {name}
                  {cents !== undefined ? ` · ${formatCents(cents)}` : ""}
                </NativeSelectOption>
              );
            })}
          </NativeSelect>
        </Field>
      )}
      <MoneyField
        label={m.bk_field_override_amount()}
        value={value.priceCents}
        onChange={(priceCents) => onChange((row) => ({ ...row, priceCents }))}
      />
    </>
  );
}
