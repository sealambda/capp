import { describe, expect, test } from "vitest";
import type { z } from "zod";
import { importPeopleInput, type OnFile, planImport } from "./import.ts";

type Row = z.input<typeof importPeopleInput>["people"][number];

const on = "2026-12-27";
const cardTypes = [
  { code: "CLUB", federationPartyCode: null, periodEndMonth: 8, periodEndDay: 31, graceDays: 0 },
  { code: "FIV", federationPartyCode: "FIV", periodEndMonth: 12, periodEndDay: 31, graceDays: 31 },
].map((type) => ({
  ...type,
  name: type.code,
  description: null,
  isBase: false,
  requiresMedicalCert: false,
  requestable: true,
  sortOrder: 0,
  active: true,
}));
const nobody: OnFile = {
  parties: [],
  contacts: [],
  addresses: [],
  identifiers: [],
  guardians: [],
  cards: [],
  certificates: [],
  cardTypes,
};
type Stored = Partial<OnFile["parties"][number]> & { displayName: string };
/** A club with these people on file; the tax code, email and phone go where the directory keeps them. */
const club = (...people: Stored[]): OnFile => ({
  ...nobody,
  parties: people.map((person, index) => ({
    id: `p${index}`,
    userId: null,
    code: null,
    kind: "person" as const,
    firstName: null,
    lastName: null,
    birthDate: null,
    birthYear: null,
    birthPlace: null,
    birthProvince: null,
    taxCode: null,
    vatNumber: null,
    email: null,
    phone: null,
    notes: null,
    tags: ["member"],
    crmTags: [],
    loginEmail: null,
    active: true,
    memberRole: null,
    ...person,
  })),
  contacts: people.flatMap(({ email, phone }, index) =>
    [
      { channel: "email" as const, value: email },
      { channel: "phone" as const, value: phone },
    ].flatMap(({ channel, value }) =>
      value ? [{ id: `c${index}`, partyId: `p${index}`, channel, value, label: "", isPreferred: true }] : [],
    ),
  ),
  identifiers: people.flatMap(({ taxCode }, index) =>
    taxCode
      ? [
          {
            id: `i${index}`,
            partyId: `p${index}`,
            kind: "codice_fiscale",
            value: taxCode,
            issuer: null,
            issuedOn: null,
            expiresOn: null,
            isPrimary: true,
          },
        ]
      : [],
  ),
});
const plan = (file: OnFile, ...rows: Partial<Row>[]) => {
  let id = 0;
  const people = rows.map((row) => ({ firstName: "Mario", lastName: "Rossi", ...row }));
  return planImport(importPeopleInput.parse({ people }).people, file, { on, newId: (prefix) => `${prefix}_${++id}` });
};
const statuses = (...args: Parameters<typeof plan>) => plan(...args).map(({ status, partyId }) => [status, partyId]);

describe("who a row is about", () => {
  test.each<[string, Stored[], Partial<Row>, "created" | "updated" | "unchanged" | "refused", string | null]>([
    ["nobody by that name", [{ displayName: "Anna Verdi" }], {}, "created", null],
    ["the same tax code", [{ displayName: "Mario Rossi", taxCode: "X1" }], { taxCode: "x 1" }, "updated", "p0"],
    ["another person's tax code", [{ displayName: "Anna Rossi", taxCode: "X1" }], { taxCode: "X1" }, "refused", null],
    [
      "name and birth date, whatever the accents and the order",
      [{ displayName: "ROSSI Màrio", birthDate: "1980-01-02" }],
      { birthDate: "1980-01-02" },
      "updated",
      "p0",
    ],
    [
      "a second name on file",
      [{ displayName: "Mario Luigi Rossi", birthDate: "1980-01-02" }],
      { birthDate: "1980-01-02" },
      "unchanged",
      "p0",
    ],
    [
      "a namesake born another day",
      [{ displayName: "Mario Rossi", birthDate: "1980-01-02" }],
      { birthDate: "1991-01-02" },
      "created",
      null,
    ],
    [
      "a namesake with another tax code",
      [{ displayName: "Mario Rossi", taxCode: "X1" }],
      { taxCode: "X2" },
      "created",
      null,
    ],
    [
      "the same birth date and another tax code",
      [{ displayName: "Mario Rossi", birthDate: "1980-01-02", taxCode: "X1" }],
      { birthDate: "1980-01-02", taxCode: "X2" },
      "refused",
      null,
    ],
    [
      "a slip in the tax code: the same name and email",
      [{ displayName: "Mario Rossi", email: "m@x.it", taxCode: "X1" }],
      { email: "m@x.it", taxCode: "X2" },
      "refused",
      null,
    ],
    [
      "father and son with one email",
      [{ displayName: "Mario Rossi", email: "m@x.it", taxCode: "X1", birthDate: "1950-01-02" }],
      { email: "m@x.it", taxCode: "X2", birthDate: "1980-01-02" },
      "created",
      null,
    ],
    ["a name and nothing else", [{ displayName: "Mario Rossi" }], { taxCode: "X1" }, "refused", null],
    [
      "a name and their phone",
      [{ displayName: "Mario Rossi", phone: "+39 333 1234567" }],
      { phone: "3331234567" },
      "updated",
      "p0",
    ],
    ["a relative's email", [{ displayName: "Anna Rossi", email: "r@x.it" }], { email: "r@x.it" }, "created", null],
    ["two of them", [{ displayName: "Mario Rossi" }, { displayName: "Mario Rossi" }], {}, "refused", null],
    [
      "somebody archived, or erased on request",
      [{ displayName: "Mario Rossi", taxCode: "X1", active: false }],
      { taxCode: "X1" },
      "refused",
      null,
    ],
  ])("%s", (_, people, row, status, partyId) => {
    expect(statuses(club(...people), row)).toEqual([[status, partyId]]);
  });

  test("the list itself may name someone twice", () => {
    const [first, again, namesake] = plan(
      nobody,
      { birthDate: "1980-01-02" },
      { birthDate: "1980-01-02", email: "m@x.it" },
      { birthDate: "1991-01-02" },
    );
    expect([first?.status, again?.status, namesake?.status]).toEqual(["created", "refused", "created"]);
    expect(again?.reason).toContain("row 1");
  });
});

describe("what a row adds", () => {
  test("only what is missing; what differs stays and is reported", () => {
    const file = club({
      displayName: "Mario Rossi",
      firstName: "Mario",
      lastName: "Rossi",
      taxCode: "X1",
      email: "old@x.it",
      birthPlace: "Como",
      tags: ["member"],
    });
    const [row] = plan(file, {
      taxCode: "X1",
      email: "new@x.it",
      phone: "333 1234567",
      birthPlace: "Lecco",
      birthDate: "1980-01-02",
      tags: ["member", "instructor"],
    });
    expect(row).toMatchObject({
      status: "updated",
      added: ["birthDate", "instructor", "phone"],
      differs: ["birthPlace", "email"],
      write: { party: { birthDate: "1980-01-02", tags: ["member", "instructor"] }, email: null, phone: "333 1234567" },
    });
    expect(row?.write?.party).not.toHaveProperty("birthPlace");
  });

  test("a card runs through the season it names, even one that is over", () => {
    const cards = [
      { cardType: "club", seasonYear: 2026 },
      { cardType: "CLUB", seasonYear: 2027, number: "12" },
      { cardType: "FIV", seasonYear: 2026, number: "99" },
    ];
    expect(plan(nobody, { cards })[0]?.write?.cards).toMatchObject([
      { validFrom: "2025-09-01", validTo: "2026-08-31", federationStatus: "not_applicable" },
      { validFrom: "2026-09-01", validTo: "2027-08-31", externalCardNumber: "12" },
      // Issued already: it must not come up among the cards to ask the federation for.
      { validFrom: "2026-01-01", validTo: "2026-12-31", graceUntil: "2027-01-31", federationStatus: "issued" },
    ]);
  });

  test("a card already here is left alone: given its number, or still waiting to be paid", () => {
    const stored = {
      id: "m1",
      partyId: "p0",
      seasonYear: 2026,
      cardType: "CLUB",
      validFrom: "2026-09-10",
      // Sold late under the season before: it is the card for 2027.
      validTo: "2027-08-31",
      graceUntil: "2027-08-31",
      status: "active" as const,
      federationStatus: "not_applicable" as const,
      externalCardNumber: null,
      issuedAt: null,
      sourceOperationId: "op1",
    };
    const file = club({ displayName: "Mario Rossi", firstName: "Mario", lastName: "Rossi", taxCode: "X1" });
    const row = { taxCode: "X1", cards: [{ cardType: "CLUB", seasonYear: 2027, number: "7" }] };
    const [numbered] = plan({ ...file, cards: [stored] }, row);
    expect(numbered?.added).toEqual(["CLUB 2027 number"]);
    expect(numbered?.write?.cards).toMatchObject([{ id: "m1", seasonYear: 2026, externalCardNumber: "7" }]);
    const [unpaid] = plan({ ...file, cards: [{ ...stored, status: "pending_payment" }] }, row);
    expect(unpaid).toMatchObject({ status: "unchanged", differs: ["CLUB 2027"] });
  });

  test("a certificate an officer turned down stays turned down", () => {
    const file = club({ displayName: "Mario Rossi", firstName: "Mario", lastName: "Rossi", taxCode: "X1" });
    const certificate = { kind: "agonistico" as const, expiresOn: "2027-06-30" };
    const of = (status: string) => ({ ...file, certificates: [{ partyId: "p0", ...certificate, status }] });
    const [turnedDown] = plan(of("rejected"), { taxCode: "X1", certificate });
    expect(turnedDown).toMatchObject({ status: "unchanged", differs: ["certificate"] });
    expect(plan(of("approved"), { taxCode: "X1", certificate })[0]).toMatchObject({ status: "unchanged", differs: [] });
  });

  test.each<[string, Partial<Row>]>([
    ["a card the club does not have", { cards: [{ cardType: "XYZ", seasonYear: 2026 }] }],
    ["a season too far ahead", { cards: [{ cardType: "CLUB", seasonYear: 2028 }] }],
    [
      "the same card twice",
      {
        cards: [
          { cardType: "CLUB", seasonYear: 2027 },
          { cardType: "CLUB", seasonYear: 2027 },
        ],
      },
    ],
    ["a certificate without a date", { certificate: {} }],
    ["a birth date in the future", { birthDate: "2068-01-01" }],
  ])("%s is refused, with the whole row", (_, row) => {
    expect(plan(nobody, row)[0]).toMatchObject({ status: "refused", write: null });
  });

  test("a misspelt column is refused, and empty cells count as nothing", () => {
    const people = [{ firstName: "Mario", lastName: "Rossi", codiceFiscale: "X1" }];
    expect(importPeopleInput.safeParse({ people }).success).toBe(false);
    expect(plan(nobody, { taxCode: "", email: "", phone: "", birthDate: "" })[0]).toMatchObject({
      status: "created",
      added: ["member"],
    });
    // Forgetting to choose writes nothing.
    expect(importPeopleInput.parse({ people: [{ firstName: "A", lastName: "B" }] }).dryRun).toBe(true);
  });
});
