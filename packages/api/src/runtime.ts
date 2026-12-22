// Composition-root helpers. Apps depend on `@capp/api` only, so the database driver is
// re-exported here instead of making `apps/web` depend on `@capp/db`.
export { createDb } from "@capp/db/d1";
