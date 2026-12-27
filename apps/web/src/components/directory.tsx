import type { AppRouterClient } from "@capp/api";
import { PARTY_TAGS } from "@capp/api/schemas";
import { formatCents, formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { Field, FieldGroup, FieldLabel } from "@capp/ui/components/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@capp/ui/components/item";
import { Progress } from "@capp/ui/components/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@capp/ui/components/tabs";
import { ToggleGroup, ToggleGroupItem } from "@capp/ui/components/toggle-group";
import { cn } from "@capp/ui/lib/utils";
import { useStore } from "@tanstack/react-form";
import { type ReactElement, type ReactNode, useEffect, useId, useRef } from "react";
import { z } from "zod";
import { Chips, figure, row, TextInput } from "./bookkeeping.tsx";
import { submit, useAppForm } from "./form.tsx";

// Pieces the directory, the books and the dashboard share.

/** Tabs that are links, so every tab has its own URL. `children` is what the open one shows. */
export function LinkTabs({
  label,
  value,
  tabs,
  children,
}: {
  label: string;
  /** The open tab, or the name of a page that sits under none of them. */
  value: string;
  /** `[value, label, the link that opens it]` per tab. */
  tabs: (readonly [string, string, ReactElement])[];
  children: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  // On a phone the strip is wider than the screen: show the open tab. Not `scrollIntoView`, which moves the page too.
  useEffect(() => {
    const open = strip.current?.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
    if (!strip.current || !open) return;
    const box = strip.current.getBoundingClientRect();
    strip.current.scrollLeft += open.left + open.width / 2 - (box.left + box.width / 2);
  }, [value]);
  return (
    <Tabs value={value} className="gap-4 md:gap-6">
      <div ref={strip} className="overflow-x-auto print:hidden">
        <TabsList aria-label={label}>
          {tabs.map(([tab, text, link]) => (
            <TabsTrigger key={tab} value={tab} nativeButton={false} render={link}>
              {text}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <TabsContent value={value} className="grid grid-cols-1 gap-4 md:gap-6">
        {children}
      </TabsContent>
    </Tabs>
  );
}

const TAG_LABELS: Record<(typeof PARTY_TAGS)[number], () => string> = {
  member: m.dir_tag_member,
  instructor: m.dir_tag_instructor,
  staff: m.dir_tag_staff,
  customer: m.dir_tag_customer,
  supplier: m.dir_tag_supplier,
  federation: m.dir_tag_federation,
};
export const tagLabel = (tag: string) => TAG_LABELS[tag as keyof typeof TAG_LABELS]?.() ?? tag;

const ROLE_LABELS: Record<string, () => string> = {
  owner: m.role_owner,
  admin: m.role_admin,
  instructor: m.role_instructor,
  member: m.role_member,
  auditor: m.role_auditor,
};
export const roleLabel = (role: string) => ROLE_LABELS[role]?.() ?? role;

export type Access =
  | { status: "none" }
  | { status: "invited"; email: string; role: string; expiresAt: string }
  | { status: "active"; role: string };
export const accessLabel = (access: Access) =>
  access.status === "active"
    ? roleLabel(access.role)
    : access.status === "invited"
      ? m.dir_access_invited()
      : m.dir_access_none();

/** A party code as it is typed: only what the server takes. */
export const toPartyCode = (text: string) => text.toUpperCase().replace(/^[_-]+|[^A-Z0-9_-]/g, "");

const partySchema = z.object({
  kind: z.enum(["person", "organization"]),
  displayName: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  birthDate: z.string(),
  taxCode: z.string(),
  vatNumber: z.string(),
  email: z.string(),
  phone: z.string(),
  notes: z.string(),
  tags: z.array(z.enum(PARTY_TAGS)),
  code: z.string(),
});
export type PartyValues = z.infer<typeof partySchema>;

/** A person's or a company's quick-create form (for adding one in the directory dialog). */
export function PartyForm({
  initial,
  submitLabel,
  onSubmit,
  disabled,
}: {
  initial?: Partial<PartyValues>;
  submitLabel: string;
  onSubmit: (values: PartyValues) => Promise<void>;
  disabled?: boolean;
}) {
  const rolesId = useId();
  const defaultValues: PartyValues = {
    kind: "person",
    displayName: "",
    firstName: "",
    lastName: "",
    birthDate: "",
    taxCode: "",
    vatNumber: "",
    email: "",
    phone: "",
    notes: "",
    tags: [],
    code: "",
    ...initial,
  };
  const form = useAppForm({
    defaultValues,
    // The server checks the rest (required name, email's shape, lengths) and says what is wrong.
    validators: { onChange: partySchema },
    onSubmit: ({ value }) => onSubmit(value),
  });
  const person = useStore(form.store, (state) => state.values.kind === "person");
  const federation = useStore(form.store, (state) => state.values.tags.includes("federation"));
  const text = (
    name: "displayName" | "firstName" | "lastName" | "taxCode" | "vatNumber" | "email" | "phone",
    label: string,
    type = "text",
  ) => (
    <form.AppField name={name}>
      {(field) => <field.TextField label={label} type={type} disabled={disabled} />}
    </form.AppField>
  );

  return (
    <form onSubmit={submit(form)} noValidate>
      <FieldGroup>
        <form.AppField name="kind">
          {(field) => (
            <Chips
              label={m.dir_kind()}
              value={field.state.value}
              disabled={disabled}
              options={[
                { value: "person", label: m.dir_kind_person() },
                { value: "organization", label: m.dir_kind_organization() },
              ]}
              onChange={(kind) => field.handleChange(kind === "organization" ? "organization" : "person")}
            />
          )}
        </form.AppField>
        {person ? (
          <div className="grid gap-4 sm:grid-cols-2">
            {text("firstName", m.crm_first_name())}
            {text("lastName", m.crm_last_name())}
          </div>
        ) : (
          text("displayName", m.dir_company_name())
        )}
        <form.AppField name="tags">
          {(field) => (
            <Field>
              <FieldLabel id={rolesId}>{m.dir_roles()}</FieldLabel>
              <ToggleGroup
                multiple
                aria-labelledby={rolesId}
                variant="outline"
                className="w-full flex-wrap"
                disabled={disabled}
                value={field.state.value}
                onValueChange={(tags) => field.handleChange(tags as PartyValues["tags"])}
              >
                {PARTY_TAGS.filter((tag) => tag !== "member").map((tag) => (
                  <ToggleGroupItem key={tag} value={tag}>
                    {tagLabel(tag)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
          )}
        </form.AppField>
        {federation && (
          // Card types find a federation by its code: without one it could never have a card.
          <form.AppField name="code" validators={{ onChange: z.string().min(1) }}>
            {(field) => (
              <field.TextField
                label={m.dir_code()}
                description={m.dir_federation_code_hint()}
                transform={toPartyCode}
                maxLength={32}
                disabled={disabled}
              />
            )}
          </form.AppField>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {text("email", m.email_label(), "email")}
          {text("phone", m.dir_phone(), "tel")}
          {text("taxCode", m.dir_tax_code())}
          {person ? (
            <form.AppField name="birthDate">
              {(field) => (
                <TextInput
                  label={m.crm_birth_date()}
                  type="date"
                  disabled={disabled}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                />
              )}
            </form.AppField>
          ) : (
            text("vatNumber", m.dir_vat_number())
          )}
        </div>
        <form.AppField name="notes">
          {(field) => <field.TextField label={m.dir_notes()} rows={3} disabled={disabled} />}
        </form.AppField>
        {!disabled && (
          <form.AppForm>
            <form.SubmitButton>{submitLabel}</form.SubmitButton>
          </form.AppForm>
        )}
      </FieldGroup>
    </form>
  );
}

type Instructor = NonNullable<Awaited<ReturnType<AppRouterClient["bookkeeping"]["partyStatement"]>>["instructor"]>;

/** The monthly reimbursement limit as a bar: amateur sports instructors are capped at €400 a month. */
export function InstructorCard({ instructor }: { instructor: Instructor }) {
  const capId = useId();
  const month = (yearMonth: string) => formatDay(`${yearMonth}-01`, { month: "long", year: "numeric" });
  const cap = instructor.monthlyCapCents;
  return (
    <Card className="@container/card">
      <CardHeader>
        <CardDescription>{m.bk_instructor_open()}</CardDescription>
        <CardTitle className={figure}>{formatCents(instructor.openTotalCents)}</CardTitle>
        {instructor.capExceeded && (
          <CardAction>
            <Badge variant="destructive">{m.bk_instructor_cap_exceeded()}</Badge>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="grid gap-2">
        {cap !== null && (
          <>
            <Progress
              value={Math.min(1, instructor.monthSettledGrossCents / Math.max(1, cap)) * 100}
              aria-labelledby={capId}
              className={cn(instructor.capExceeded && "**:data-[slot=progress-indicator]:bg-destructive")}
            />
            <p id={capId} className="text-muted-foreground text-sm">
              {m.bk_instructor_cap({
                amount: formatCents(instructor.monthSettledGrossCents),
                cap: formatCents(cap),
              })}
            </p>
          </>
        )}
        <p className="text-muted-foreground text-sm">
          {m.bk_instructor_ytd({ amount: formatCents(instructor.ytdSettledGrossCents) })}
        </p>
        {instructor.groups.length > 0 && (
          <ul className="grid">
            {instructor.groups.map((group) => (
              <li key={`${group.month}-${group.boatId}`}>
                <Item className="px-0">
                  <ItemContent>
                    <ItemTitle className={row}>
                      {m.bk_outings_on({ count: group.count, boat: group.boatName ?? "—" })}
                    </ItemTitle>
                    <ItemDescription className="capitalize">{month(group.month)}</ItemDescription>
                  </ItemContent>
                  <ItemActions className="text-sm tabular-nums">{formatCents(group.openCents)}</ItemActions>
                </Item>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
