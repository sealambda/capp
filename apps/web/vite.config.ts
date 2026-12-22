import { paraglideOptions } from "@capp/i18n/paraglide";
import { cloudflare } from "@cloudflare/vite-plugin";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The port is fixed because APP_URL (Better Auth's trusted origin) points at it.
export default defineConfig({
  server: { port: 3000, strictPort: true },
  preview: { port: 3000, strictPort: true },
  resolve: { tsconfigPaths: true },
  // The client entry is React + TanStack Router/Query + Zod: ~560 kB minified, ~175 kB gzipped.
  build: { chunkSizeWarningLimit: 600 },
  plugins: [
    // Recompiles packages/i18n/messages/*.json into packages/i18n/src/generated on every edit.
    paraglideVitePlugin(paraglideOptions),
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tailwindcss(),
    tanstackStart(),
    react(),
  ],
});
