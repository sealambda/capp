import type { AddressDraft, ContactDraft } from "~/components/crm.tsx";

// What the officers' form about a person and the person's own profile share: how contacts, addresses
// and consents go from the server into a form, and what of them goes back.

type Consents = Record<string, boolean>;

const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

/** The entries of `after` that differ from `before`: a form sends only these. */
export const changes = <T extends object>(before: T, after: T) =>
  Object.fromEntries(
    Object.entries(after).filter(([key, value]) => !same(value, before[key as keyof T])),
  ) as Partial<T>;

/** A row of a list the server gave an id, or a role, which is its own. */
type Row = string | { id?: string | undefined };
const idOf = (row: Row) => (typeof row === "string" ? row : row.id);
const byId = (rows: Row[]) => new Map(rows.map((row) => [idOf(row), row]));

/**
 * What someone changed in a form, put onto what the server has `now`. The form may have been open for
 * an hour: sending the rest of what it shows would undo what someone else saved meanwhile. Lists are
 * saved whole, so theirs go row by row: a phone corrected here keeps an email added elsewhere.
 * shortcut: two saves within the same moment can still cross; give the person a version if they do.
 */
function merge<T>(before: T, after: T, now: T): T {
  if (same(before, after)) return now;
  if (Array.isArray(after)) return mergeRows(before as Row[], after, now as Row[]) as T;
  if (typeof after !== "object" || after === null) return after;
  const [was, theirs] = [before, now] as Record<string, unknown>[];
  const fields = Object.entries(after).map(([key, mine]) => [key, merge(was?.[key], mine, theirs?.[key])]);
  return { ...now, ...Object.fromEntries(fields) };
}

function mergeRows(before: Row[], after: Row[], now: Row[]): Row[] {
  const [was, mine, theirs] = [byId(before), byId(after), byId(now)];
  const kept = now.flatMap((row) => {
    const [old, edited] = [was.get(idOf(row)), mine.get(idOf(row))];
    if (old === undefined) return row;
    return edited === undefined ? [] : merge(old, edited, row);
  });
  // New here, or changed here and removed elsewhere.
  const added = after.filter((row) => {
    const id = idOf(row);
    return id === undefined || (!theirs.has(id) && !same(row, was.get(id)));
  });
  return [...kept, ...added];
}

export const contactValues = (person: {
  contacts: ContactDraft[];
  addresses: (Omit<AddressDraft, "postalCode" | "province"> & { postalCode: string | null; province: string | null })[];
  consents: { purposeCode: string; granted: boolean }[];
}) => ({
  emails: person.contacts.filter(({ channel }) => channel === "email"),
  phones: person.contacts.filter(({ channel }) => channel === "phone"),
  addresses: person.addresses.map(
    (address): AddressDraft => ({
      id: address.id,
      label: address.label,
      street: address.street,
      postalCode: address.postalCode ?? "",
      city: address.city,
      province: address.province ?? "",
      country: address.country,
      isPrimary: address.isPrimary,
    }),
  ),
  consents: Object.fromEntries(person.consents.map((c) => [c.purposeCode, c.granted])) as Consents,
});

/** A row added and never filled in: it comes with a label and a country. */
const isBlank = ({ street, postalCode, city, province }: AddressDraft) =>
  [street, postalCode, city, province].every((text) => text.trim() === "");

/** What an address someone started still lacks. */
export const missingIn = (address: AddressDraft) => ({
  street: !isBlank(address) && address.street.trim() === "",
  city: !isBlank(address) && address.city.trim() === "",
});

/** For the form: an address without its street or city would not be saved, so it is not let through. */
export const checkAddresses = ({ value }: { value: AddressDraft[] }) =>
  value.map(missingIn).some(({ street, city }) => street || city) ? "incomplete" : undefined;

export const contactPatch = ({ emails, phones, addresses, consents }: ReturnType<typeof contactValues>) => ({
  contacts: [...emails, ...phones].filter(({ value }) => value.trim() !== ""),
  addresses: addresses.filter((address) => !isBlank(address)),
  consents,
});

/** What to send of a form about a person: what was changed in it, and of the consents only the answers that were. */
export function editsOf<T extends { consents: Consents }>(before: T, after: T, now: T) {
  const next = merge(before, after, now);
  const { consents = {}, ...edits } = changes(now, next);
  const answers = Object.entries(changes(now.consents, consents));
  return {
    ...edits,
    ...(answers.length > 0 && {
      consents: answers.map(([purposeCode, granted]) => ({ purposeCode, granted: granted === true })),
    }),
  };
}
