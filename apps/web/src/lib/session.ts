import { ORPCError } from "@orpc/client";
import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { orpc } from "./orpc.ts";

/** The signed-in user and their organizations, or `null` when signed out. */
export async function fetchMe(queryClient: QueryClient) {
  try {
    return await queryClient.fetchQuery(orpc.me.queryOptions());
  } catch (error) {
    if (error instanceof ORPCError && error.code === "UNAUTHORIZED") return null;
    throw error;
  }
}

/** Route guard: sends signed-out visitors to sign-in and brings them back afterwards. */
export async function requireMe(queryClient: QueryClient, href: string) {
  const me = await fetchMe(queryClient);
  if (!me) throw redirect({ to: "/auth/sign-in", search: { redirect: href } });
  return me;
}
