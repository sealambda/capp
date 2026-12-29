import { expect, test } from "vitest";
// @ts-expect-error Vite reads the file as text, which nothing here tells TypeScript.
import balances from "../../../../docs/balances.csv?raw";
// @ts-expect-error As above.
import template from "../../../../docs/people.csv?raw";
import { importBalancesInput, importPeopleInput, planImport } from "./import.ts";
import { balancesFromCsv, peopleFromCsv } from "./import-csv.ts";

test("the format we hand out goes in whole", () => {
  const { people } = importPeopleInput.parse({ people: peopleFromCsv(template) });
  const rule = { federationPartyCode: null, periodEndMonth: 8, periodEndDay: 31, graceDays: 0 };
  const cardTypes = ["CLUB", "UISP", "FIV"].map((code) => ({
    ...rule,
    code,
    name: code,
    description: null,
    isBase: false,
    requiresMedicalCert: false,
    requestable: true,
    sortOrder: 0,
    active: true,
  }));
  const nobody = {
    parties: [],
    contacts: [],
    addresses: [],
    identifiers: [],
    guardians: [],
    cards: [],
    certificates: [],
  };
  const plans = planImport(people, { ...nobody, cardTypes }, { on: "2026-12-29", newId: (prefix) => prefix });
  expect(plans.map(({ name, status, reason, added }) => [name, status, reason, added])).toEqual([
    [
      "Elena Prova",
      "created",
      null,
      [
        ...["birthDate", "birthPlace", "birthProvince", "member", "instructor", "email", "phone", "address", "taxCode"],
        ...["CLUB 2027", "UISP 2027", "FIV 2026", "certificate"],
      ],
    ],
    ["Teo Prova", "created", null, ["birthDate", "member", "CLUB 2027", "certificate", "guardianName"]],
  ]);
});

test("a file as Excel saves it: day first, quotes, blank lines, last cells left out", () => {
  const csv = [
    "firstName;lastName;birthDate;tags;address.street;cards.FIV.seasonYear;cards.FIV.number;identifiers.id_card.value;;",
    'Nicolò;"D""Alò; junior";2/1/1980;member, staff;"Via Lago 1\nscala B";2026;0778;CA1;;',
    ";;;;;;;;;",
    "Anna;Verdi",
    "",
  ].join("\r\n");
  expect(peopleFromCsv(csv)).toEqual([
    {
      firstName: "Nicolò",
      lastName: 'D"Alò; junior',
      birthDate: "1980-01-02",
      tags: ["member", "staff"],
      address: { street: "Via Lago 1\nscala B" },
      cards: [{ cardType: "FIV", seasonYear: 2026, number: "0778" }],
      identifiers: [{ kind: "id_card", value: "CA1" }],
    },
    { firstName: "Anna", lastName: "Verdi" },
  ]);
  expect(peopleFromCsv("firstName,lastName\nAnna,Verdi")).toEqual([{ firstName: "Anna", lastName: "Verdi" }]);
});

test.each([
  ["a column twice", "email;email\na@x.it;b@x.it", "twice"],
  ["a cell under no column", "firstName;\nAnna;Verdi", "Line 2"],
  ["a column that needs to say more", "firstName;cards\nAnna;CLUB 2027", '"cards"'],
  ["a phone Excel took for a number", "firstName;phone\nAnna;3,93331E+11", "Excel shortened"],
  ["a quote never closed", 'firstName;lastName\nAnna;"Verdi\nMario;Rossi', "quote"],
])("%s stops it: nothing is lost in silence", (_, csv, message) => {
  expect(() => peopleFromCsv(csv)).toThrow(message);
});

test("what the import does not know reaches it, and is refused there", () => {
  const refused = (csv: string) => !importPeopleInput.safeParse({ people: peopleFromCsv(csv) }).success;
  expect(refused("firstName;lastName\nAnna;Verdi")).toBe(false);
  expect(refused("firstName;lastName;codiceFiscale\nAnna;Verdi;X1")).toBe(true);
  expect(refused("firstName;lastName;birthDate\nAnna;Verdi;2/1/80")).toBe(true);
  expect(refused("firstName;lastName;cards.CLUB.seasonYear\nAnna;Verdi;2026/27")).toBe(true);
});

test("balances: the format we hand out, and amounts however they are written", () => {
  const list = (csv: string) => importBalancesInput.safeParse({ date: "2026-12-31", balances: balancesFromCsv(csv) });
  expect(list(balances).data?.balances.map(({ balance, amountCents }) => [balance, amountCents])).toEqual([
    ["owes_us", 25_000],
    ["we_owe", 8000],
    ["paid_ahead", 5000],
    ["owes_us", 122_000],
    ["we_owe", 35_000],
    ["we_owe", 12_000],
  ]);
  const cents = (amount: string) =>
    list(`name;balance;amount;description\nAnna;owes_us;${amount};Quota`).data?.balances[0]?.amountCents;
  expect(["12", "12,5", "12.50", "1234,56", "1.234,56", "€ 1.234,56", "12,50 €"].map(cents)).toEqual([
    1200, 1250, 1250, 123_456, 123_456, 123_456, 1250,
  ]);
  // One could be a thousand euros or one, the others are no amount to owe.
  expect(["1.234", "1,234.56", "-50", "0", "dodici"].map(cents)).toEqual(Array(5).fill(undefined));
});
