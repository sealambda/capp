import { m } from "@capp/i18n/messages";
import { getLocale, getTextDirection } from "@capp/i18n/runtime";
import { Toaster } from "@capp/ui/components/sonner";
import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Outlet, Scripts, useHydrated } from "@tanstack/react-router";
import styles from "../styles.css?url";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "capp" },
      { name: "description", content: m.meta_description() },
    ],
    links: [{ rel: "stylesheet", href: styles }],
  }),
  component: Root,
});

function Root() {
  // `data-hydrated` tells E2E tests when server-rendered buttons have their handlers attached.
  const hydrated = useHydrated();
  return (
    <html lang={getLocale()} dir={getTextDirection()}>
      <head>
        <HeadContent />
      </head>
      <body data-hydrated={hydrated ? "" : undefined}>
        <Outlet />
        <Toaster position="top-center" />
        <Scripts />
      </body>
    </html>
  );
}
