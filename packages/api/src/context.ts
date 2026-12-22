import type { Auth } from "@capp/auth";
import type { AppEnv } from "@capp/config/env";
import type { Logger } from "@capp/config/logger";
import type { EmailPort, StoragePort, WaitUntilFn } from "@capp/core";
import type { Db } from "@capp/db";

/** Everything a procedure may touch, built once per request by the runtime entrypoint. */
export interface AppContext {
  db: Db;
  storage: StoragePort;
  email: EmailPort;
  env: AppEnv;
  logger: Logger;
  waitUntil: WaitUntilFn;
  headers: Headers;
  auth: Auth;
}
