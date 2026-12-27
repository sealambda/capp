# Importing the club's member list

There is no import screen: the list is sent to one endpoint, as often as needed. A spreadsheet is
converted to JSON once (by hand, with a script, or by an assistant), checked with a trial run, then
sent for real. The same list can be sent again, whole or corrected: it only adds what is missing.

## What it does

- **Adds people and completes the ones on file.** What the club has already written always wins: a row
  fills empty fields, and what it says differently is reported in `differs` and left alone.
- **Keeps cards already held, without charging anyone.** Someone without a card in force is priced as a
  non-member, so send the current cards along with the people.
- **Keeps the dates of the medical certificate**, already approved. Files are not taken.
- **Sends no email and no invitation**, and assumes no consent: privacy answers have to come from the
  person.

It does not carry what people owe today, the courses they are enrolled in, or the outings they have
left: enter those in capp after the import.

## Steps

1. In Settings, check that the card types are there (`cardType` is their code), and create an API key
   with the `directory:import` scope only.
2. Convert the list. Dates are `YYYY-MM-DD`. One person is one row, with all their cards. An empty cell
   may be left out or sent as `""`; when a whole `address`, `certificate`, card or document is empty,
   leave it out.
3. Send it. Without `"dryRun": false` nothing is written, and the answer says what would happen.
4. Fix the rows that come back `refused`, and look at `differs`. Repeat until the answer is right.
5. Send it with `"dryRun": false`, then send it once more: every row that went in should be
   `unchanged`.
6. Look at a few people in the directory, then revoke the key.

```sh
curl -X POST https://<your capp>/api/rest/orgs/<slug>/intake/people \
  -H "authorization: Bearer $CAPP_KEY" -H 'content-type: application/json' \
  --data @people.json
```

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

| Field          | Notes                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| `tags`         | `member`, `instructor`, `staff`. Left out: `["member"]`. Students are members enrolled in a course     |
| `guardianName` | The parent of a minor                                                                                  |
| `identifiers`  | `id_card`, `passport`, `nautical_licence`, `gmdss`, `licence`, `other`. The tax code has its own field |
| `cards`        | `seasonYear` is the year the card ends in: one lasting to 31 August 2027 is `2027`                     |
| `certificate`  | `issuedOn`, `expiresOn` or both; `kind` is `non_agonistico` (default) or `agonistico`                  |

A call takes up to 500 people. Send one call at a time.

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

The list is personal data, and certificate dates are health data: keep the file out of repositories and
chats, and delete it when the import is done.
