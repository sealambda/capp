import { getLocale } from "./generated/runtime.js";

// Thin wrappers over `Intl`, which V8 ships: no bundle cost on Workers or in the browser.
// Timestamps are stored in UTC and formatted here, at render time. `locale` defaults to the
// current request's (or browser's) locale; emails and background tasks must pass it explicitly.

export const formatDate = (
  value: Date,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium" },
  locale: string = getLocale(),
) => new Intl.DateTimeFormat(locale, options).format(value);

export const formatNumber = (value: number, options?: Intl.NumberFormatOptions, locale: string = getLocale()) =>
  new Intl.NumberFormat(locale, options).format(value);

export const formatCurrency = (value: number, currency: string, locale: string = getLocale()) =>
  formatNumber(value, { style: "currency", currency }, locale);

/** `formatRelativeTime(-1, "day")` → "yesterday" / "ieri". */
export const formatRelativeTime = (value: number, unit: Intl.RelativeTimeFormatUnit, locale: string = getLocale()) =>
  new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(value, unit);
