# Importing the club's lists

A club starts from two spreadsheets, sent in this order:

1. [people.csv](people.csv): who the members are, with their cards and certificate dates.
2. [balances.csv](balances.csv): what people and companies owe the club, are owed by it, or have paid
   ahead, on the day its books here begin. See [What is owed](#what-is-owed).

There is no import screen: a script turns each into JSON, which is sent to its endpoint, first as a
trial run and then for real. The list of people can be sent again, whole or corrected: it only adds what
is missing.

## What the list of people does

- **Adds people and completes the ones on file.** What the club has already written always wins: a row
  fills empty fields, and what it says differently is reported in `differs` and left alone.
- **Keeps cards already held, without charging anyone.** Someone without a card in force is priced as a
  non-member, so send the current cards along with the people.
- **Keeps the dates of the medical certificate**, already approved. Files are not taken.
- **Sends no email and no invitation**, and assumes no consent: privacy answers have to come from the
  person.

It does not carry the courses people are enrolled in, or the outings they have left: enter those in capp
after the import. Companies are not in it either: add them in the directory.

## Steps

1. In Settings, check that the card types are there (`cardType` is their code), and create an API key
   with the `directory:import` scope only.
2. Copy the list into the columns of [people.csv](people.csv) (see [The spreadsheet](#the-spreadsheet)),
   save it outside the repository, and convert it: `pnpm people:json ~/list.csv` writes `~/list.json`,
   set for a trial run.
3. Send it. Without `"dryRun": false` nothing is written, and the answer says what would happen.
4. Fix the rows that come back `refused`, and look at `differs`. Repeat until the answer is right.
5. Send it with `"dryRun": false`, at the top of the JSON, then send it once more: every row that went
   in should be `unchanged`.
6. Look at a few people in the directory, then revoke the key.

```sh
curl -X POST https://<your capp>/api/rest/orgs/<slug>/intake/people \
  -H "authorization: Bearer $CAPP_KEY" -H 'content-type: application/json' \
  --data @"$HOME/list.json"
```

## The spreadsheet

One file, one row per person, with everything about them on it. The two people in
[people.csv](people.csv) are examples: replace them.

| Columns                                                        | What goes in them                                                                |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `lastName`, `firstName`                                        | The only two that every row needs                                                |
| `birthDate`, `taxCode`                                         | At least one of them, whenever known: they tell namesakes apart                  |
| `birthPlace`, `birthProvince`, `email`, `phone`                |                                                                                  |
| `guardianName`                                                 | The parent of a minor                                                            |
| `tags`                                                         | `member`, `instructor`, `staff`, with a space between them. Empty means `member` |
| `address.street`, `.postalCode`, `.city`, `.province`          | Street and city both, or none of the four                                        |
| `certificate.kind`, `.issuedOn`, `.expiresOn`                  | `non_agonistico` (default) or `agonistico`, and one date or both                 |
| `cards.CLUB.seasonYear`, `.number`; the same for `UISP`, `FIV` | The year the card ends in. The number may be empty                               |

- Columns can be in any order, and those not needed can be deleted. For another card type, add columns
  with its code in the middle: `cards.<code>.seasonYear`. Documents can come along the same way, if ever
  wanted: `identifiers.id_card.value` is the number, `identifiers.id_card.expiresOn` its expiry.
- Dates are `2027-06-30` or `30/06/2027`, always day first and with the whole year.
- A second card of the same type (last season's, say) goes in another file in this format, sent after the first. Repeat `birthDate` or `taxCode` there, and `tags`:
  left empty, they make the person a `member`.
- In Excel, set the columns of phones, postal codes and numbers as text before filling them, or it drops
  the leading zeros and the `+`. Keep the list as `.xlsx`, make corrections there and save a new CSV each
  time: a CSV opened again in Excel loses them too, and a second import does not replace a wrong phone.
- Save as "CSV UTF-8": the script refuses other encodings, which would spoil the accents. Both `;` and `,`
  work as separators.
- In the answer, `row` counts people from 1: with no blank lines, row 1 is line 2 of the spreadsheet.

## The JSON

What the script writes, for a list that comes from somewhere else than a spreadsheet:

```json
{
  "dryRun": true,
  "people": [
    {
      "firstName": "Elena",
      "lastName": "Prova",
      "birthDate": "1985-03-04",
      "birthPlace": "Lecco",
      "birthProvince": "LC",
      "taxCode": "PRVLNE85C44E507X",
      "email": "elena@example.com",
      "phone": "+39 333 7654321",
      "address": { "street": "Via Lago 1", "postalCode": "23900", "city": "Lecco", "province": "LC" },
      "tags": ["member", "instructor"],
      "identifiers": [
        { "kind": "nautical_licence", "value": "CO 123", "issuer": "MCTC Como", "expiresOn": "2031-05-01" }
      ],
      "cards": [
        { "cardType": "CLUB", "seasonYear": 2027 },
        { "cardType": "FIV", "seasonYear": 2026, "number": "F-778" }
      ],
      "certificate": { "kind": "non_agonistico", "expiresOn": "2027-06-30" }
    }
  ]
}
```

Only `firstName` and `lastName` are required. A field with any other name, or a date written another way,
refuses the whole call: the answer lists every such mistake, and in its `path` people are counted from 0.

| Field         | Notes                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `tags`        | `member`, `instructor`, `staff`. Left out: `["member"]`. Students are members enrolled in a course     |
| `identifiers` | `id_card`, `passport`, `nautical_licence`, `gmdss`, `licence`, `other`. The tax code has its own field |
| `cards`       | `seasonYear` is the year the card ends in: one lasting to 31 August 2027 is `2027`                     |
| `certificate` | `issuedOn`, `expiresOn` or both; `kind` is `non_agonistico` (default) or `agonistico`                  |

An empty field may be left out or sent as `""`; when a whole `address`, `certificate`, card or document
is empty, leave it out. A call takes up to 500 people: split a longer list. Send one call at a time.

## Who a row is about

A row is matched by tax code, else by name with the same birth date, else by name with the same email or
phone. An email alone is never enough: families share one. When someone with that name is on file and
nothing tells whether it is them, the row is refused and nobody is added: put a birth date or a tax code
in both places and send it again. So is a row whose tax code differs from the one on file for the same
name and birth date, email or phone: one of the two is probably mistyped. Archived people are never
changed, so those erased on request do not come back.

Each person goes in whole or not at all, and a refused row does not hold up the others. A card or a
certificate imported by mistake is removed from the person's page; take it out of the list too, or
sending the list again brings it back.

## What is owed

One row for each debt, not a total for each person: that is how they are paid off later.

| Column        | What goes in it                                                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`        | As in the directory, where they must be already, companies included                                                                                                                                                      |
| `taxCode`     | Tax code, or VAT number for a company. When filled, it decides who it is; needed for namesakes                                                                                                                           |
| `balance`     | `owes_us` (they owe the club), `we_owe` (the club owes them), `paid_ahead` (money already paid in)                                                                                                                       |
| `amount`      | In euros, always positive: `250`, `250,00`, `1.220,00`. With VAT, if there is any                                                                                                                                        |
| `account`     | What it was for, by its code in the chart of accounts: `4010` membership fees, `4020` licence courses, `5010` instructors' reimbursements, `5040` boats, … `2040` for what is due to UISP or FIV. Empty for `paid_ahead` |
| `vatRate`     | `22`, `10`, `5`, `4` or `0`, only for what is owed on a commercial account (`4110`, `4120`)                                                                                                                              |
| `description` | What they will read when paying it: say which year it is from                                                                                                                                                            |

1. Create an API key with the `bk:treasury_ops:draft` scope only.
2. `pnpm balances:json ~/balances.csv 2026-12-31` writes `~/balances.json`. The date is the last day before
   the club's books here begin, so usually the end of the fiscal year before.
3. Send it to `/api/rest/orgs/<slug>/intake/balances`, as above. A trial run answers `ready`, with the two
   totals to compare with the old books, or `refused`, with the reason beside each row whose person or
   company cannot be told. Compare `name` with `onFile` for companies: their tax code alone decides. A wrong
   account or a missing VAT rate is an error for the whole call, which names the first one found.
4. Send it with `"dryRun": false`. It is one operation, saved as a draft: the owner finds it in the inbox,
   can open it line by line, and approves it. Nothing is owed before that.

A file takes up to 90 rows: put the rest in a second one, keeping everyone's rows together. Whoever has
opening balances recorded cannot be given others, so a list sent twice does not double them. To correct
one, cancel the operation, which works until somebody pays something on it, and send the list again.

The other side of every row is equity (`3000`): the income, the cost and the VAT are in the books the club
kept before, and are not counted again. When a debt is paid, the cash report shows it under its account.
What is in the cash box and at the bank is not in this list: the owner records it as one manual entry on the
same date, debit `1000` and `1010`, credit `3000`. Boat deposits still held are not covered.

## Keeping it private

The lists are personal data, and certificate dates are health data: keep the files out of repositories and
chats, and delete them, with the JSON made from them, when the import is done.
