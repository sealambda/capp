import { expect, test, vi } from "vitest";
import { parseEnv } from "./env.ts";
import { createLogger, redact } from "./logger.ts";

const valid = {
  APP_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "x".repeat(32),
  EMAIL_FROM: "noreply@example.com",
};

test("parseEnv applies defaults and coerces the verification switch", () => {
  const env = parseEnv({ ...valid, AUTH_REQUIRE_EMAIL_VERIFICATION: "true" });
  expect(env.NODE_ENV).toBe("development");
  expect(env.AUTH_REQUIRE_EMAIL_VERIFICATION).toBe(true);
  expect(parseEnv(valid).AUTH_REQUIRE_EMAIL_VERIFICATION).toBe(false);
});

test("parseEnv rejects a short secret", () => {
  expect(() => parseEnv({ ...valid, BETTER_AUTH_SECRET: "short" })).toThrow();
  // Set to nothing is not set: the default applies, and what has none is missing.
  expect(parseEnv({ ...valid, NODE_ENV: "" }).NODE_ENV).toBe("development");
  expect(() => parseEnv({ ...valid, EMAIL_FROM: "" })).toThrow();
});

test("redact masks sensitive keys at any depth", () => {
  expect(
    redact({
      user: "alice",
      password: "hunter2",
      headers: { Cookie: "a=b", accept: "*/*" },
      list: [{ apiToken: "t" }],
    }),
  ).toEqual({
    user: "alice",
    password: "[REDACTED]",
    headers: { Cookie: "[REDACTED]", accept: "*/*" },
    list: [{ apiToken: "[REDACTED]" }],
  });
});

test("redact drops the values of a failed query and keeps its cause", () => {
  const cause = new Error("D1_ERROR: UNIQUE constraint failed: dir_parties.tax_code");
  const failed = new Error("Failed query: insert into dir_parties values (?, ?)\nparams: pty_1,RSSMRA80A01H501U", {
    cause,
  });
  const logged = JSON.stringify(redact({ error: failed }));
  expect(logged).not.toContain("RSSMRA80A01H501U");
  expect(logged).toContain("insert into dir_parties");
  expect(logged).toContain("UNIQUE constraint failed");
});

test("logger emits one JSON line with the request id and redacted fields", () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  createLogger({ requestId: "req_1" }).info("signed in", { authorization: "Bearer abc", userId: "u1" });
  const line = JSON.parse(info.mock.calls[0]?.[0] as string);
  expect(line).toMatchObject({
    level: "info",
    requestId: "req_1",
    message: "signed in",
    authorization: "[REDACTED]",
    userId: "u1",
  });
});
