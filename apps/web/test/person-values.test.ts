import { describe, expect, test } from "vitest";
import { checkAddresses, contactPatch, contactValues, editsOf } from "~/lib/person-values.ts";

const email = (id: string | undefined, value: string, isPreferred = false) => ({
  ...(id && { id }),
  channel: "email" as const,
  value,
  label: "personal",
  isPreferred,
});
const phone = { id: "cnt_p", channel: "phone" as const, value: "+39 333", label: "mobile", isPreferred: true };
const home = {
  id: "adr_1",
  label: "residence",
  street: "Via Roma 1",
  postalCode: null,
  city: "Como",
  province: null,
  country: "IT",
  isPrimary: true,
};
const person = contactValues({
  contacts: [email("cnt_a", "a@example.com", true), email("cnt_b", "b@example.com"), phone],
  addresses: [home],
  consents: [
    { purposeCode: "newsletter", granted: true },
    { purposeCode: "photo_video", granted: false },
  ],
});
/** A person in the shape that is sent: the form opened on `opened`, changed to `after`, saved over `now`. */
const opened = { notes: "", tags: ["staff", "member"], ...contactPatch(person) };
const [a, b] = person.emails;
if (!a || !b) throw new Error("no emails");

describe("what a person's form sends", () => {
  test("nothing it was not asked to change, whatever others saved since", () => {
    expect(editsOf(opened, structuredClone(opened), opened)).toEqual({});
    expect(editsOf(opened, opened, { ...opened, notes: "newer", contacts: [phone], consents: {} })).toEqual({});
  });

  test("the field and the consent that changed, and no other", () => {
    const consents = { ...opened.consents, photo_video: true, whatsapp: true };
    const now = { ...opened, consents: { newsletter: false, photo_video: false } };
    expect(editsOf(opened, { ...opened, notes: "Ha la patente", consents }, now)).toEqual({
      notes: "Ha la patente",
      consents: [
        { purposeCode: "photo_video", granted: true },
        // Asked since the form was opened, and ticked in it.
        { purposeCode: "whatsapp", granted: true },
      ],
    });
  });

  test("a list with the rows others changed, added and removed meanwhile", () => {
    const theirs = email("cnt_c", "c@example.com");
    const now = { ...opened, contacts: [{ ...a, value: "a2@example.com" }, theirs, phone] };
    const mine = email(undefined, "mine@example.com", true);
    // Here: one email added and made the preferred one, the phone corrected.
    const after = { ...opened, contacts: [{ ...a, isPreferred: false }, b, mine, { ...phone, value: "+39 334" }] };
    expect(editsOf(opened, after, now)).toEqual({
      contacts: [{ ...a, value: "a2@example.com", isPreferred: false }, theirs, { ...phone, value: "+39 334" }, mine],
    });
    // Removed here, and changed here though removed there.
    expect(editsOf(opened, { ...opened, contacts: [b, phone] }, now)).toEqual({ contacts: [theirs, phone] });
    const corrected = { ...b, value: "b2@example.com" };
    expect(editsOf(opened, { ...opened, contacts: [a, corrected, phone] }, now)).toEqual({
      contacts: [...now.contacts, corrected],
    });
  });

  test("the role that was chosen beside those others gave", () => {
    const now = { ...opened, tags: ["staff", "member", "supplier"] };
    expect(editsOf(opened, { ...opened, tags: ["member", "instructor"] }, now)).toEqual({
      tags: ["member", "supplier", "instructor"],
    });
  });

  test("an address without its city is held back, a row never filled in is left out", () => {
    const [address] = person.addresses;
    if (!address) throw new Error("no address");
    const row = {
      label: "domicile",
      street: "",
      postalCode: "",
      city: "",
      province: "",
      country: "IT",
      isPrimary: false,
    };
    expect(checkAddresses({ value: [address, row] })).toBeUndefined();
    expect(contactPatch({ ...person, addresses: [address, row] }).addresses).toEqual([address]);
    expect(checkAddresses({ value: [address, { ...row, street: "Via Verdi 2" }] })).toBe("incomplete");
    expect(checkAddresses({ value: [address, { ...row, postalCode: "22100" }] })).toBe("incomplete");
  });
});
