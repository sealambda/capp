import { z } from "zod";
import type { OrgProfilePort } from "../bookkeeping/ports.ts";
import type { createBookkeepingService } from "../bookkeeping/service.ts";
import { type OperationSummary, todayInTimeZone } from "../bookkeeping/types.ts";
import type { CrmRepo } from "../crm/ports.ts";
import { groupByParty } from "../crm/service.ts";
import {
  IDENTIFIER_KINDS,
  optDate,
  optText,
  type PartyAddressRow,
  type PartyContactRow,
  type PartyIdentifierRow,
} from "../crm/types.ts";
import { ConflictError, DomainError, rethrowPartyError, ValidationError } from "../errors.ts";
import { type CardTypeRule, certificateDates, computeCardValidity, coversSeason } from "../membership/cards.ts";
import { MEDICAL_CERT_KINDS, type MembershipCardView, type MembershipRepo } from "../membership/types.ts";
import { type Actor, authorize } from "../rbac.ts";
import type { DirectoryAdminPort, PartyDetails, PersonImport } from "./ports.ts";

// How a club brings in the people it already has: a list, sent as often as needed. Every object is
// strict, so a misspelt column is refused instead of being lost.

const text = (max: number) => z.string().trim().min(1).max(max);

const personRow = z.strictObject({
  firstName: text(80),
  lastName: text(80),
  birthDate: optDate,
  birthPlace: optText(120),
  birthProvince: optText(40),
  taxCode: optText(32).transform((value) => value?.replace(/\s/g, "").toUpperCase() ?? null),
  email: z
    .union([z.literal(""), z.email().max(254)])
    .nullish()
    .transform((value) => value?.toLowerCase() || null),
  phone: optText(40),
  address: z
    .strictObject({
      street: text(200),
      postalCode: optText(20),
      city: text(120),
      province: optText(40),
      country: text(80).default("IT"),
    })
    .optional(),
  guardianName: optText(120),
  tags: z
    .array(z.enum(["member", "instructor", "staff"]))
    .max(3)
    .default(["member"]),
  /** Licences and identity documents; the tax code has its own field. */
  identifiers: z
    .array(
      z.strictObject({
        kind: z.enum(IDENTIFIER_KINDS).exclude(["codice_fiscale", "vat_number"]),
        value: text(120),
        issuer: optText(120),
        issuedOn: optDate,
        expiresOn: optDate,
      }),
    )
    .max(20)
    .default([]),
  /** Cards already held and paid for: nothing is charged. `seasonYear` is the year the card ends in. */
  cards: z
    .array(
      z.strictObject({
        cardType: text(64).toUpperCase(),
        seasonYear: z.number().int().min(2000).max(2100),
        number: optText(80),
      }),
    )
    .max(30)
    .default([]),
  certificate: z
    .strictObject({ kind: z.enum(MEDICAL_CERT_KINDS).default("non_agonistico"), issuedOn: optDate, expiresOn: optDate })
    .optional(),
});

export const importPeopleInput = z.strictObject({
  /** Says what would happen and writes nothing: what a call that forgets to choose gets. */
  dryRun: z.boolean().default(true),
  // Each person is a write of their own, and D1 allows 1,000 queries a call on its free plan.
  people: z.array(personRow).min(1).max(500),
});

type PersonRow = z.output<typeof personRow>;

/** A tax code or a VAT number, however it is spaced and with or without its country. */
const fiscalCode = (value: string) =>
  value
    .replace(/\s/g, "")
    .toUpperCase()
    .replace(/^IT(?=\d{11}$)/, "");

const VAT_RATES = ["22", "10", "5", "4", "0"] as const;

export const importBalancesInput = z.strictObject({
  dryRun: z.boolean().default(true),
  /** The last day before the club's books here begin. */
  date: z.iso.date(),
  /** One row for each debt, not a total for each person: a payment settles them one by one. */
  balances: z
    .array(
      z.strictObject({
        name: text(160),
        /** Or the VAT number, for a company. */
        taxCode: optText(32).transform((value) => value && fiscalCode(value)),
        balance: z.enum(["owes_us", "we_owe", "paid_ahead"]),
        amountCents: z.number().int().positive(),
        /** The income or the expense it was for. */
        account: optText(16),
        vatRate: z.enum(VAT_RATES).optional(),
        description: text(200),
      }),
    )
    .min(1)
    // As many as one operation holds.
    .max(90),
});

/** Everything on file that a list is compared with. */
export interface OnFile {
  parties: PartyDetails[];
  contacts: PartyContactRow[];
  addresses: PartyAddressRow[];
  identifiers: PartyIdentifierRow[];
  guardians: { partyId: string; guardianName: string | null }[];
  cards: MembershipCardView[];
  certificates: { partyId: string; kind: string; expiresOn: string; status: string }[];
  cardTypes: CardTypeRule[];
}

export interface ImportedRow {
  /** Its place in the list, from 1. */
  row: number;
  name: string;
  status: "created" | "updated" | "unchanged" | "refused";
  partyId: string | null;
  /** What was missing and is now there. */
  added: string[];
  /** What the list says otherwise than the club's records, which stay as they are. */
  differs: string[];
  /** Why the row was refused, all of it. */
  reason: string | null;
}

/** The words of a name, however it is accented, cased and ordered. */
const wordsOf = (name: string) =>
  new Set(
    name
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
const sameText = (a: string, b: string) => [...wordsOf(a)].join() === [...wordsOf(b)].join();
const sameWords = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((word) => b.has(word));
/** The same words, or all of the shorter name's: "Mario Rossi" may be on file as "Mario Luigi Rossi". */
const sameName = (a: Set<string>, b: Set<string>) => {
  const [short, long] = a.size <= b.size ? [a, b] : [b, a];
  return sameWords(a, b) || (short.size > 1 && [...short].every((word) => long.has(word)));
};
/** The same number, with or without its country prefix. */
const samePhone = (a: string, b: string) => {
  const [x, y] = [a.replace(/\D/g, ""), b.replace(/\D/g, "")];
  return x !== "" && y !== "" && (x.endsWith(y) || y.endsWith(x));
};

const blank = {
  firstName: null,
  lastName: null,
  birthDate: null,
  birthPlace: null,
  birthProvince: null,
  tags: [] as string[],
};

/**
 * Decides, for each row, who it is about and what it adds to them. Whatever is on file wins: a row
 * only fills what is empty, so the same list can be sent again. When it cannot be told who a row is
 * about, the row is refused: a person twice is mended by hand, two people made one are not.
 */
export function planImport(
  rows: PersonRow[],
  file: OnFile,
  { on, newId }: { on: string; newId: (prefix: string) => string },
): (ImportedRow & { write: PersonImport | null })[] {
  const contacts = groupByParty(file.contacts);
  const addresses = groupByParty(file.addresses);
  const identifiers = groupByParty(file.identifiers);
  const cards = groupByParty(file.cards);
  const certificates = groupByParty(file.certificates);
  const guardians = new Map(file.guardians.map((record) => [record.partyId, record.guardianName]));

  type Known = Pick<PartyDetails, "id" | "kind" | "active" | "displayName" | keyof typeof blank> & {
    words: Set<string>;
    taxCodes: string[];
    emails: string[];
    phones: string[];
  };
  const people = file.parties.map((party): Known => {
    const ofChannel = (channel: string) =>
      (contacts.get(party.id) ?? []).flatMap((contact) => (contact.channel === channel ? contact.value : []));
    return {
      ...party,
      words: wordsOf(party.displayName),
      taxCodes: (identifiers.get(party.id) ?? []).flatMap(({ kind, value }) =>
        kind === "codice_fiscale" ? value : [],
      ),
      emails: ofChannel("email"),
      phones: ofChannel("phone"),
    };
  });
  const rowOf = new Map<string, number>();

  function whoIs(row: PersonRow, words: Set<string>): Known | null {
    const holder = row.taxCode ? people.find(({ taxCodes }) => taxCodes.includes(row.taxCode ?? "")) : undefined;
    if (holder) {
      if (holder.kind === "person" && sameName(holder.words, words)) return holder;
      throw new ConflictError("This tax code is on file under another name");
    }
    const namesakes = people.filter((person) => person.kind === "person" && sameName(person.words, words));
    const { birthDate, email, phone } = row;
    const born = namesakes.filter((person) => birthDate && person.birthDate === birthDate);
    // Another birth date is another person. An email alone tells nothing: families share one.
    const possible = namesakes.filter((person) => !(birthDate && person.birthDate) || person.birthDate === birthDate);
    const reached = possible.filter(
      (person) =>
        (email && person.emails.includes(email)) || (phone && person.phones.some((value) => samePhone(value, phone))),
    );
    // More likely a slip in one of the two codes than two people.
    if (row.taxCode && [...born, ...reached].some(({ taxCodes }) => taxCodes.length > 0)) {
      throw new ConflictError(
        "Someone with this name, and the same birth date, email or phone, is on file with another tax code",
      );
    }
    if (born[0] && born.length === 1) return born[0];
    if (reached[0] && reached.length === 1) return reached[0];
    if (possible.some(({ taxCodes }) => !row.taxCode || taxCodes.length === 0)) {
      throw new ConflictError(
        "Someone with this name is on file, and nothing tells whether it is them: add a tax code or a birth date to both",
      );
    }
    return null;
  }

  function plan(row: PersonRow, place: number) {
    const displayName = `${row.firstName} ${row.lastName}`;
    const words = wordsOf(displayName);
    if (row.birthDate && row.birthDate > on) throw new ValidationError("The birth date is in the future");
    const found = whoIs(row, words);
    const earlier = found && rowOf.get(found.id);
    if (earlier) throw new ConflictError(`The same person as row ${earlier}: put all of them in one row`);
    // Archived people include those erased on request, whose name and tax code stay: a list must not bring them back.
    if (found && !found.active) throw new ConflictError("This person is archived");
    const known = found ?? { ...blank, id: newId("pty"), displayName, taxCodes: [], emails: [], phones: [] };

    const added: string[] = [];
    const differs: string[] = [];
    /** What goes in an empty field; one that already says something else is left, and reported. */
    const fill = (field: string, stored: string | null, given: string | null, same = sameText) => {
      if (given === null || (stored !== null && same(stored, given))) return null;
      (stored === null ? added : differs).push(field);
      return stored === null ? given : null;
    };
    /** The same for one of several: any of them that matches will do. */
    const fillAny = (field: string, stored: string[], given: string | null, same = sameText) =>
      fill(field, stored.find((value) => given !== null && same(value, given)) ?? stored[0] ?? null, given, same);

    const party: PersonImport["party"] = { displayName: known.displayName };
    if (!sameWords(wordsOf(known.displayName), words)) differs.push("name");
    else if (!known.firstName && !known.lastName) {
      party.firstName = row.firstName;
      party.lastName = row.lastName;
      if (found) added.push("name");
    }
    for (const field of ["birthDate", "birthPlace", "birthProvince"] as const) {
      const value = fill(field, known[field], row[field]);
      if (value !== null) party[field] = value;
    }
    const tags = row.tags.filter((tag) => !known.tags.includes(tag));
    if (tags.length > 0) {
      party.tags = [...known.tags, ...new Set(tags)];
      added.push(...new Set(tags));
    }

    const email = fillAny("email", known.emails, row.email, (a, b) => a === b);
    const phone = fillAny("phone", known.phones, row.phone, samePhone);
    const whereabouts = ({ street, city }: { street: string; city: string }) => `${street} ${city}`;
    const address = fillAny(
      "address",
      (addresses.get(known.id) ?? []).map(whereabouts),
      row.address ? whereabouts(row.address) : null,
    );

    const held = identifiers.get(known.id) ?? [];
    const documents: PersonImport["identifiers"] = [];
    const none = { issuer: null, issuedOn: null, expiresOn: null };
    if (row.taxCode && known.taxCodes.length === 0) {
      documents.push({ id: newId("pid"), kind: "codice_fiscale", value: row.taxCode, ...none, isPrimary: true });
      added.push("taxCode");
    }
    for (const given of row.identifiers) {
      const stored = held.find(({ kind, value }) => kind === given.kind && sameText(value, given.value));
      if (!stored) {
        documents.push({ ...given, id: newId("pid"), isPrimary: !held.some(({ kind }) => kind === given.kind) });
        added.push(given.kind);
        continue;
      }
      const [issuer, issuedOn, expiresOn] = (["issuer", "issuedOn", "expiresOn"] as const).map((field) =>
        fill(`${given.kind} ${field}`, stored[field], given[field]),
      );
      if (issuer || issuedOn || expiresOn) {
        documents.push({
          id: stored.id,
          kind: stored.kind,
          value: stored.value,
          issuer: issuer ?? stored.issuer,
          issuedOn: issuedOn ?? stored.issuedOn,
          expiresOn: expiresOn ?? stored.expiresOn,
          isPrimary: stored.isPrimary,
        });
      }
    }

    const newCards: PersonImport["cards"] = [];
    for (const given of row.cards) {
      const name = `${given.cardType} ${given.seasonYear}`;
      const type = file.cardTypes.find(({ code }) => code === given.cardType);
      if (!type) {
        const codes = file.cardTypes.map(({ code }) => code).join(", ");
        throw new ValidationError(`Unknown card "${given.cardType}": the club has ${codes || "none yet"}`);
      }
      if (given.seasonYear > Number(on.slice(0, 4)) + 1) throw new ValidationError(`${name} is too far ahead`);
      const same = (card: { cardType: string; seasonYear: number; validTo: string }) =>
        card.cardType === given.cardType && coversSeason(card, given.seasonYear);
      if (newCards.some(same)) throw new ValidationError(`${name} is there twice`);
      const federationStatus = type.federationPartyCode ? ("issued" as const) : ("not_applicable" as const);
      const stored = (cards.get(known.id) ?? []).find(same);
      if (stored) {
        // One waiting to be paid here is not paid because a list has it: the payment activates it.
        if (stored.status !== "active") differs.push(name);
        else {
          const number = fill(`${name} number`, stored.externalCardNumber, given.number);
          if (number) newCards.push({ ...stored, externalCardNumber: number, federationStatus });
        }
        continue;
      }
      // From the day after the season before ended: `seasonYear` is the year the card ends in.
      const { validTo: before } = computeCardValidity(type, given.seasonYear - 1, `${given.seasonYear - 1}-01-01`);
      const first = new Date(`${before}T00:00:00Z`);
      first.setUTCDate(first.getUTCDate() + 1);
      newCards.push({
        id: newId("mem"),
        cardType: type.code,
        seasonYear: given.seasonYear,
        ...computeCardValidity(type, given.seasonYear, first.toISOString().slice(0, 10)),
        externalCardNumber: given.number,
        federationStatus,
      });
      added.push(name);
    }

    let certificate: PersonImport["certificate"] = null;
    if (row.certificate) {
      const { kind } = row.certificate;
      const dates = certificateDates(row.certificate, on);
      const stored = (certificates.get(known.id) ?? []).find(
        (cert) => cert.kind === kind && cert.expiresOn === dates.expiresOn,
      );
      // An officer turned that one down: a list does not overrule them.
      if (stored?.status === "rejected") differs.push("certificate");
      if (!stored) {
        certificate = { id: newId("med"), kind, ...dates };
        added.push("certificate");
      }
    }
    const guardianName = fill("guardianName", guardians.get(known.id) ?? null, row.guardianName);

    rowOf.set(known.id, place);
    if (!found) {
      people.push({
        ...known,
        kind: "person",
        active: true,
        birthDate: row.birthDate,
        words,
        taxCodes: row.taxCode ? [row.taxCode] : [],
        emails: row.email ? [row.email] : [],
        phones: row.phone ? [row.phone] : [],
      });
    }
    const write: PersonImport = {
      partyId: known.id,
      isNew: !found,
      party,
      email,
      phone,
      address: address !== null && row.address ? row.address : null,
      identifiers: documents,
      cards: newCards,
      certificate,
      guardianName,
    };
    const status = !found ? ("created" as const) : added.length > 0 ? ("updated" as const) : ("unchanged" as const);
    return { status, partyId: found?.id ?? null, added, differs, write: status === "unchanged" ? null : write };
  }

  return rows.map((row, index) => {
    const about = { row: index + 1, name: `${row.firstName} ${row.lastName}`, reason: null };
    try {
      return { ...about, ...plan(row, index + 1) };
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      return { ...about, ...refusedFor(error.message) };
    }
  });
}

const refusedFor = (reason: string) => ({
  status: "refused" as const,
  partyId: null,
  added: [],
  differs: [],
  reason,
  write: null,
});

export function createImportService(deps: {
  actor: Actor;
  directory: Pick<DirectoryAdminPort, "listParties" | "listMemberships" | "importPerson">;
  crm: Pick<CrmRepo, "listPartyContacts" | "listPartyAddresses" | "listPartyIdentifiers" | "listMemberRecords">;
  membership: Pick<MembershipRepo, "listCardTypes" | "listMedicalCerts">;
  bookkeeping: Pick<ReturnType<typeof createBookkeepingService>, "preview" | "submit">;
  profile: OrgProfilePort;
  newId: (prefix: string) => string;
  now?: () => number;
}) {
  const { actor, directory, crm, membership, bookkeeping, newId } = deps;
  const now = deps.now ?? Date.now;
  return {
    /**
     * Brings in the club's own list: people, their documents, the cards they hold and the dates of
     * their certificate. Nobody is charged, invited or written to, and no consent is assumed.
     */
    // shortcut: two calls at the same moment can both add someone who has no tax code; send one at a time.
    async importPeople(input: z.output<typeof importPeopleInput>) {
      authorize(actor, "directory:import", { organizationId: actor.organizationId });
      const [parties, contacts, addresses, identifiers, guardians, cards, certificates, cardTypes, profile] =
        await Promise.all([
          directory.listParties(),
          crm.listPartyContacts(),
          crm.listPartyAddresses(),
          crm.listPartyIdentifiers(),
          crm.listMemberRecords(),
          directory.listMemberships(),
          membership.listMedicalCerts({}),
          membership.listCardTypes(),
          deps.profile.getProfile(),
        ]);
      const file = { parties, contacts, addresses, identifiers, guardians, cards, certificates, cardTypes };
      const plans = planImport(input.people, file, { on: todayInTimeZone(profile.timeZone, now()), newId });
      const people: ImportedRow[] = [];
      for (const { write, ...row } of plans) {
        if (input.dryRun || !write) {
          people.push(row);
          continue;
        }
        try {
          await directory.importPerson(write, { userId: actor.userId, at: now() }).catch(rethrowPartyError);
          people.push({ ...row, partyId: write.partyId });
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          const { write: _, ...refused } = refusedFor(error.message);
          people.push({ ...row, ...refused });
        }
      }
      const count = (status: ImportedRow["status"]) => people.filter((row) => row.status === status).length;
      return {
        dryRun: input.dryRun,
        created: count("created"),
        updated: count("updated"),
        unchanged: count("unchanged"),
        refused: count("refused"),
        people,
      };
    },

    /**
     * What people and companies on file owed the club, were owed by it or had paid ahead when its books
     * here begin. The list is one operation, so one row that cannot be placed holds up all of them.
     */
    async importBalances({ dryRun, date, balances }: z.output<typeof importBalancesInput>) {
      authorize(actor, "bk:treasury_ops:draft", { organizationId: actor.organizationId });
      const parties = (await directory.listParties()).filter((party) => party.active);
      const rows = balances.map(({ name, taxCode }, index) => {
        const words = wordsOf(name);
        const found = parties.filter((party) =>
          taxCode
            ? [party.taxCode, party.vatNumber].some((code) => code && fiscalCode(code) === taxCode)
            : sameWords(wordsOf(party.displayName), words),
        );
        const party = found.length === 1 ? found[0] : undefined;
        const by = taxCode ? "with this tax code or VAT number" : "by this name";
        // A slip in the code would put the debt on somebody else. A company's name is written in many ways.
        const another = party?.kind === "person" && !sameName(wordsOf(party.displayName), words);
        const reason = party
          ? another
            ? "This tax code is on file under another name"
            : null
          : found.length > 1
            ? `More than one is on file ${by}`
            : `Nobody is on file ${by}: add them to the directory first`;
        return { row: index + 1, name, partyId: party?.id ?? null, onFile: party?.displayName ?? null, reason };
      });
      const result = { dryRun, rows, operationId: null, owedToClubCents: 0, owedByClubCents: 0 };
      if (rows.some((row) => row.reason)) return { ...result, status: "refused" as const };

      const request = {
        recipeId: "opening_balances",
        input: {
          date,
          lines: balances.map(({ balance, amountCents, account, vatRate, description }, index) => ({
            party: rows[index]?.partyId,
            balance,
            amountCents,
            ...(account ? { accountCode: account } : {}),
            ...(vatRate ? { vatRateBps: String(Number(vatRate) * 100) } : {}),
            description,
          })),
        },
      };
      const totals = ({ values }: OperationSummary) => ({
        owedToClubCents: Number(values.chargedCents),
        owedByClubCents: Number(values.movedCents),
      });
      if (dryRun) {
        const { summary } = await bookkeeping.preview(request);
        return { ...result, ...totals(summary), status: "ready" as const };
      }
      const { operation } = await bookkeeping.submit({ ...request, idempotencyKey: newId("imp") });
      // A draft unless the owner sent it themselves: a key may not write in the books.
      return { ...result, ...totals(operation.summary), operationId: operation.id, status: operation.status };
    },
  };
}
