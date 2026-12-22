let lastTime = 0;
let sequence = 0;

/**
 * Prefixed, time-ordered id (UUIDv7 payload): `pty_018f…`. Sorts by creation time — also within a
 * millisecond, so the rows of one ledger commit read back in the order they were written (a
 * Worker's clock stands still between two awaits, so whole commits share one timestamp).
 */
export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const now = Date.now();
  if (now > lastTime) {
    lastTime = now;
    sequence = 0;
  } else if (++sequence > 0xfff) {
    // More than 4096 ids in one millisecond: borrow the next one rather than repeat an order.
    lastTime += 1;
    sequence = 0;
  }
  // 48-bit big-endian millisecond timestamp, the version (7), a 12-bit counter, the variant bits.
  for (let i = 0; i < 6; i++) bytes[i] = Math.floor(lastTime / 2 ** (8 * (5 - i))) % 256;
  bytes[6] = 0x70 | (sequence >> 8);
  bytes[7] = sequence & 0xff;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return `${prefix}_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
