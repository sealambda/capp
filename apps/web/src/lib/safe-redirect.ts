/**
 * Where sign-in may send someone back to: a path on this site, else home. Parsed as the browser
 * will parse it, because `/\evil.example` and `/\t/evil.example` look like paths and are other sites.
 */
export function safeRedirect(redirect: string | undefined, origin: string): string {
  if (!redirect || !URL.canParse(redirect, origin)) return "/";
  const url = new URL(redirect, origin);
  return url.origin === origin ? url.pathname + url.search + url.hash : "/";
}
