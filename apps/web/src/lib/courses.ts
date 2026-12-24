import type { AppRouterClient } from "@capp/api";
import { coursePrice, inForce } from "@capp/api/schemas";
import { today } from "~/components/bookkeeping.tsx";
import { orpc } from "~/lib/orpc.ts";

export type Course = Awaited<ReturnType<AppRouterClient["courses"]["listCourses"]>>[number];

export type Template = Awaited<ReturnType<AppRouterClient["courses"]["listTemplates"]>>[number];

export type Price = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listPrices"]>>[number];

export type Pickers = Awaited<ReturnType<AppRouterClient["bookkeeping"]["getPickers"]>>;

/** What a course, or one variant of it, costs whoever has no price of their own: what the server charges. */
export const courseCents = (
  prices: Price[],
  course: Parameters<typeof coursePrice>[1] & { startDate?: string | null },
  variant?: string,
) =>
  coursePrice(
    prices.filter((price) => inForce(price, course.startDate || today())),
    course,
    { variant },
  ).amountCents;

export const coursesQuery = (orgSlug: string) => orpc.courses.listCourses.queryOptions({ input: { orgSlug } });

export const templatesQuery = (orgSlug: string) => orpc.courses.listTemplates.queryOptions({ input: { orgSlug } });

export const pricesQuery = (orgSlug: string) => orpc.bookkeeping.listPrices.queryOptions({ input: { orgSlug } });

export const pickersQuery = (orgSlug: string) => orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } });
