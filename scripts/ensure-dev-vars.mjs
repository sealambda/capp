// Zero-config local setup: create apps/web/.dev.vars from .env.example on first run.
import { copyFileSync, existsSync } from "node:fs";

const target = new URL("../apps/web/.dev.vars", import.meta.url);
if (!existsSync(target)) {
  copyFileSync(new URL("../.env.example", import.meta.url), target);
  console.log("Created apps/web/.dev.vars from .env.example");
}
