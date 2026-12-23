import type { AppRouterClient } from "@capp/api";
import { orpc } from "~/lib/orpc.ts";

export type Course = Awaited<ReturnType<AppRouterClient["courses"]["listCourses"]>>[number];

export type Template = Awaited<ReturnType<AppRouterClient["courses"]["listTemplates"]>>[number];

export type Price = Awaited<ReturnType<AppRouterClient["bookkeeping"]["listPrices"]>>[number];

export type Pickers = Awaited<ReturnType<AppRouterClient["bookkeeping"]["getPickers"]>>;

export const coursesQuery = (orgSlug: string) => orpc.courses.listCourses.queryOptions({ input: { orgSlug } });

export const templatesQuery = (orgSlug: string) => orpc.courses.listTemplates.queryOptions({ input: { orgSlug } });

export const pricesQuery = (orgSlug: string) => orpc.bookkeeping.listPrices.queryOptions({ input: { orgSlug } });

export const pickersQuery = (orgSlug: string) => orpc.bookkeeping.getPickers.queryOptions({ input: { orgSlug } });
