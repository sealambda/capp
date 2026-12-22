import { createMiddleware } from "@tanstack/react-start";
import { setResponseHeaders } from "@tanstack/react-start/server";

/**
 * Security headers for every response. Production scripts must carry the per-request nonce
 * (TanStack Start stamps it on its hydration scripts via `ssr.nonce` in router.tsx). Vite's dev
 * server injects un-nonced inline scripts and uses a websocket for HMR, so dev relaxes those two.
 */
function securityHeaders(nonce: string, dev: boolean): Record<string, string> {
  const csp = [
    "default-src 'self'",
    dev ? "script-src 'self' 'unsafe-inline'" : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    // Radix positions popovers with inline styles and sonner injects a <style> tag.
    "style-src 'self' 'unsafe-inline'",
    // `blob:` is used by the in-app document preview dialog (medical certificates, signed PDFs).
    "img-src 'self' data: blob:",
    "frame-src 'self' blob:",
    "font-src 'self' data:",
    dev ? "connect-src 'self' ws: wss:" : "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  return {
    "Content-Security-Policy": csp.join("; "),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    ...(dev ? {} : { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" }),
  };
}

export const securityHeadersMiddleware = createMiddleware().server(({ next }) => {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  setResponseHeaders(new Headers(securityHeaders(nonce, import.meta.env.DEV)));
  return next({ context: { nonce } });
});
