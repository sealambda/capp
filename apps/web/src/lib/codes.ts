/**
 * A code made from a name (`Corso vela base 2027` → `CORSO-VELA-BASE-2027`), none of those in `taken`:
 * the API and the exports need one, and nobody should have to invent it.
 */
export function codeFrom(name: string, taken: readonly string[] = []) {
  const base =
    name
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "-")
      // The shortest limit on a code is 32 characters, and a number may have to follow.
      .slice(0, 28)
      .replace(/^-|-$/g, "") || "X";
  let code = base;
  for (let next = 2; taken.includes(code); next++) code = `${base}-${next}`;
  return code;
}
