// Server-side entrypoint (auth, api). The web app imports `@capp/i18n/messages` and `/runtime`.
export { m } from "./generated/messages.js";
export {
  baseLocale,
  getLocale,
  isLocale as isSupportedLocale,
  type Locale as SupportedLocale,
  locales,
} from "./generated/runtime.js";
