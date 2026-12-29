// The club's lists as a spreadsheet saves them, turned into what `importPeopleInput` and
// `importBalancesInput` take. Nothing is judged here: a column or a value the import does not know is
// passed on, for the import to refuse. No imports, so that Node runs it as it is (`scripts/import-csv.mjs`).

/** `lastName`, `address.city`, `cards.FIV.number`: a column says where in a person its cells go. */
const COLUMN =
  /^(?:(address|certificate)\.|(cards|identifiers)\.([^.]+)\.|(?!(?:address|certificate|cards|identifiers)$))(\w+)$/;

/** The cells of each line. The separator is `;` where the comma is for decimals, as in Italy. */
function readCsv(text: string): string[][] {
  const separator = /^[^\r\n]*;/.test(text) ? ";" : ",";
  const cell = new RegExp(
    `(?:"((?:[^"]|"")*)"|([^"${separator}\\r\\n][^${separator}\\r\\n]*)?)(${separator}|\\r?\\n|$)`,
    "gy",
  );
  const lines: string[][] = [[]];
  let read = 0;
  for (const [all, quoted, plain, end] of text.matchAll(cell)) {
    lines.at(-1)?.push((quoted?.replaceAll('""', '"') ?? plain ?? "").trim());
    if (end !== separator) lines.push([]);
    read += all.length;
  }
  if (read < text.length) throw new Error(`Line ${lines.length}: a quote is out of place or never closed`);
  return lines;
}

/** The filled cells of each line, by column; a line with none is left out. */
function readRows(text: string) {
  const [columns = [], ...lines] = readCsv(text);
  const twice = columns.find((column, index) => column && columns.indexOf(column) !== index);
  if (twice) throw new Error(`The column "${twice}" is there twice`);
  return lines.flatMap((values, index) => {
    const line = index + 2;
    // Excel leaves out the last cells of a line when they are empty, so a short line is a good one.
    const cells = values.flatMap((value, place) => (value ? [{ column: columns[place] ?? "", value }] : []));
    for (const { column, value } of cells) {
      if (!column) throw new Error(`Line ${line}: "${value}" is under no column`);
      // The import cannot tell this from a phone, and what it writes a corrected list does not replace.
      if (/^\d([.,]\d+)?E\+\d+$/i.test(value)) {
        throw new Error(`Line ${line}: Excel shortened a number under "${column}": make that column text`);
      }
    }
    return cells.length > 0 ? [{ line, cells }] : [];
  });
}

/** Excel rewrites a date the way the country does, day first; anything else is left for the import to refuse. */
const isoDate = (value: string) =>
  value.replace(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/, (_, day: string, month: string, year: string) =>
    [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-"),
  );

function cellValue(field: string, value: string) {
  if (field === "birthDate" || field === "issuedOn" || field === "expiresOn") return isoDate(value);
  if (field === "seasonYear") return /^\d+$/.test(value) ? Number(value) : value;
  if (field === "tags") return value.split(/[\s,;]+/).filter(Boolean);
  return value;
}

type Fields = Record<string, unknown>;

export function peopleFromCsv(text: string): Fields[] {
  return readRows(text).map(({ line, cells }) => {
    const person: Fields = {};
    /** The address, the certificate, and each card and document, by the start of their columns. */
    const groups = new Map<string, Fields>();
    for (const { column, value } of cells) {
      const [, one, many, code, field = ""] = COLUMN.exec(column) ?? [];
      if (!field) throw new Error(`Line ${line}: "${column}" is not a column to import`);
      const name = one ?? (many && `${many}.${code}`);
      if (!name) {
        person[field] = cellValue(field, value);
        continue;
      }
      let group = groups.get(name);
      if (!group) {
        group = many ? { [many === "cards" ? "cardType" : "kind"]: code } : {};
        groups.set(name, group);
        if (one) person[one] = group;
        else if (many) person[many] = [...((person[many] as Fields[] | undefined) ?? []), group];
      }
      group[field] = cellValue(field, value);
    }
    return person;
  });
}

/** "1.234,50", "1234,5", "€ 1234.50" → cents. "1.234" may be either, and is left for the import to refuse. */
function centsOf(value: string) {
  const amount = value.replace(/^€\s*|\s*€$/g, "");
  const [, euros, cents = ""] = /^(\d+|\d{1,3}(?:\.\d{3})+(?=,))(?:[.,](\d{1,2}))?$/.exec(amount) ?? [];
  return euros ? Number(euros.replaceAll(".", "")) * 100 + Number(cents.padEnd(2, "0")) : value;
}

export function balancesFromCsv(text: string): Fields[] {
  return readRows(text).map(({ cells }) =>
    Object.fromEntries(
      cells.map(({ column, value }) => (column === "amount" ? ["amountCents", centsOf(value)] : [column, value])),
    ),
  );
}
