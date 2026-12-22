import { strToU8, zipSync } from "fflate";

// A minimal .xlsx writer: inline strings, euro and date formats, SUM totals, a frozen and
// filterable header row. Enough for what an accountant opens; pure TS, so it runs on Workers.

/** `money`: integer cents, written as euros. `date`: a `YYYY-MM-DD` string, written as a real date. */
type ColumnKind = "text" | "money" | "date" | "number";

export interface Sheet {
  /** At most 31 characters, none of `[]:*?/\`. */
  name: string;
  columns: { header: string; kind: ColumnKind; width?: number }[];
  rows: (string | number | null)[][];
  /** Adds a bold row with a SUM formula under every money column. */
  totals?: string;
}

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// Cell styles, by index into `cellXfs` below.
const STYLE = { money: 1, date: 2, header: 3, totalMoney: 4, totalText: 5 } as const;

const escapeXml = (text: string) =>
  text
    // Control characters are not allowed in XML 1.0.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping exactly those
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** 0 → A, 25 → Z, 26 → AA. */
export function columnName(index: number): string {
  let name = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

/** Days since 1899-12-30, the epoch spreadsheets count dates from. */
export const dateSerial = (date: string) =>
  (Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) -
    Date.UTC(1899, 11, 30)) /
  86_400_000;

const euros = (cents: number) => {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
};

function cell(ref: string, kind: ColumnKind, value: string | number | null, style?: number) {
  if (value === null || value === "") return "";
  if (kind === "money" && typeof value === "number") {
    return `<c r="${ref}" s="${style ?? STYLE.money}"><v>${euros(value)}</v></c>`;
  }
  if (kind === "date" && typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return `<c r="${ref}" s="${STYLE.date}"><v>${dateSerial(value)}</v></c>`;
  }
  if (kind === "number" && typeof value === "number") return `<c r="${ref}"><v>${value}</v></c>`;
  return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
}

function worksheet(sheet: Sheet) {
  const autoFilter =
    sheet.columns.length > 0
      ? `<autoFilter ref="A1:${columnName(sheet.columns.length - 1)}${sheet.rows.length + 1}"/>`
      : "";
  const header = sheet.columns.map((column, index) =>
    cell(`${columnName(index)}1`, "text", column.header, STYLE.header),
  );
  const body = sheet.rows.map(
    (row, rowIndex) =>
      `<row r="${rowIndex + 2}">${sheet.columns
        .map((column, index) => cell(`${columnName(index)}${rowIndex + 2}`, column.kind, row[index] ?? null))
        .join("")}</row>`,
  );
  const lastRow = sheet.rows.length + 1;
  if (sheet.totals !== undefined) {
    const totalRow = lastRow + 1;
    const cells = sheet.columns.map((column, index) => {
      const ref = `${columnName(index)}${totalRow}`;
      if (column.kind === "money") {
        // The cached value lets readers that do not recalculate show the total too.
        const total = sheet.rows.reduce(
          (sum, row) => sum + (typeof row[index] === "number" ? Number(row[index]) : 0),
          0,
        );
        // No rows: a plain zero, since the sum of nothing would be this cell adding itself.
        if (sheet.rows.length === 0) return `<c r="${ref}" s="${STYLE.totalMoney}"><v>0</v></c>`;
        const range = `${columnName(index)}2:${columnName(index)}${lastRow}`;
        return `<c r="${ref}" s="${STYLE.totalMoney}"><f>SUM(${range})</f><v>${euros(total)}</v></c>`;
      }
      return index === 0 ? cell(ref, "text", sheet.totals ?? "", STYLE.totalText) : "";
    });
    body.push(`<row r="${totalRow}">${cells.join("")}</row>`);
  }
  const widths = sheet.columns
    .map(
      (column, index) =>
        `<col min="${index + 1}" max="${index + 1}" width="${column.width ?? (column.kind === "text" ? 30 : 14)}" customWidth="1"/>`,
    )
    .join("");
  // Element order is fixed by the schema: sheetViews, cols, sheetData, autoFilter.
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData><row r="1">${header.join("")}</row>${body.join("")}</sheetData>${autoFilter}</worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`;

/** The workbook's bytes. Sheet names are cut to 31 characters and must stay unique. */
export function buildXlsx(sheets: Sheet[]): Uint8Array<ArrayBuffer> {
  const names = sheets.map((sheet) => sheet.name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31));
  if (new Set(names).size !== names.length) throw new Error("Sheet names must be unique");
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names
        .map(
          (_, index) =>
            `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join("")}</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names
        .map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
        .join("")}</sheets><definedNames>${names
        .map((name, index) => {
          const sheet = sheets[index] as Sheet;
          const range = `$A$1:$${columnName(sheet.columns.length - 1)}$${sheet.rows.length + 1}`;
          return `<definedName name="_xlnm._FilterDatabase" localSheetId="${index}" hidden="1">'${escapeXml(name.replace(/'/g, "''"))}'!${range}</definedName>`;
        })
        .join("")}</definedNames><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names
        .map(
          (_, index) =>
            `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
        )
        .join(
          "",
        )}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ),
    "xl/styles.xml": strToU8(STYLES),
  };
  sheets.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(worksheet(sheet));
  });
  // A fixed timestamp keeps the same books producing the same bytes.
  return new Uint8Array(zipSync(files, { level: 6, mtime: new Date(Date.UTC(2000, 0, 1)) }));
}
