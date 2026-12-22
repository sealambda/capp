import { fileURLToPath } from "node:url";
import type { CompilerOptions } from "@inlang/paraglide-js";

/**
 * The one place compiler options live: `pnpm i18n:compile` and the Vite plugin in `apps/web` both
 * read it, so the generated runtime is the same whichever of them ran last.
 * AsyncLocalStorage stays enabled (the default): it is what keeps concurrent Workers requests from
 * seeing each other's locale.
 */
export const paraglideOptions = {
  project: fileURLToPath(new URL("./project.inlang", import.meta.url)),
  outdir: fileURLToPath(new URL("./src/generated", import.meta.url)),
  strategy: ["cookie", "preferredLanguage", "baseLocale"],
  emitTsDeclarations: true,
} satisfies CompilerOptions;
