// The two places where the browser does arithmetic on money. Everything is integer cents.

/** "12,50" or "12.50" → 1250. Anything that is not an amount of euros and cents is `undefined`. */
export function parseEuros(text: string) {
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : undefined;
}

/** Takes `amountCents` from the items in order, each up to what is still open on it. */
export function allocateInOrder(items: { openItemId: string; amountCents: number }[], amountCents: number) {
  let left = amountCents;
  return items.flatMap((item) => {
    const taken = Math.min(item.amountCents, left);
    left -= taken;
    return taken > 0 ? [{ openItemId: item.openItemId, amountCents: taken }] : [];
  });
}
