import { paraglideMiddleware } from "@capp/i18n/server";
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";

// The Worker's entry (`main` in wrangler.jsonc). Paraglide resolves the locale (cookie, then
// Accept-Language, then English) and keeps it in AsyncLocalStorage for the whole request, so
// concurrent requests never see each other's language.
export default createServerEntry({
  // The original `request` goes to the handler: nothing is rewritten, and bodies stay unread.
  fetch: (request) => paraglideMiddleware(request, () => handler.fetch(request)),
});
