const SENSITIVE = /password|token|secret|authorization|cookie/i;
const LEVELS = ["debug", "info", "warn", "error"] as const;

type Level = (typeof LEVELS)[number];
type Fields = Record<string, unknown>;
export type Logger = Record<Level, (message: string, fields?: Fields) => void>;

/** Replaces the value of every sensitive key, at any depth, with "[REDACTED]"; an error keeps its cause. */
export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (value instanceof Error) {
    // A failed query's message ends with every value it was sent: tax codes, session tokens.
    const message = value.message.split("\nparams: ")[0];
    const stack = value.stack?.replace(value.message, () => message ?? "");
    return { name: value.name, message, stack, cause: redact(value.cause, seen) };
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, seen));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, SENSITIVE.test(key) ? "[REDACTED]" : redact(item, seen)]),
  );
}

/** Structured JSON logger: one line per event, every line carries the request id. */
export function createLogger(options: { requestId: string; minLevel?: Level }): Logger {
  const min = LEVELS.indexOf(options.minLevel ?? "info");
  const log = (level: Level) => (message: string, fields?: Fields) => {
    if (LEVELS.indexOf(level) < min) return;
    const line = JSON.stringify({
      level,
      time: new Date().toISOString(),
      requestId: options.requestId,
      message,
      ...(redact(fields ?? {}) as Fields),
    });
    console[level](line);
  };
  return { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") };
}
