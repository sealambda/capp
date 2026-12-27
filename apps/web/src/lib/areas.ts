import { redirect } from "@tanstack/react-router";

/**
 * The two areas of an organization. The office is the club's own screens, for who runs it; everyone
 * has a personal area, about themselves and the people they act for. Members and instructors only
 * have the latter: an instructor's outings are part of it. Navigation only: the server checks every call.
 */
export const hasOffice = (role: string) => role === "owner" || role === "admin" || role === "auditor";

/**
 * Whether the open home is where an instructor works. It is their own; a login not linked to its own
 * person has none, so whichever is open will do: a child shared with them must not hide the outings.
 */
export const isWorkHome = (role: string, people: { id: string; self: boolean }[], openId: string | undefined) =>
  role === "instructor" && (people.find(({ self }) => self)?.id ?? openId) === openId;

export const isOfficer = (role: string) => role === "owner" || role === "admin";

/** A page's `beforeLoad`: whoever does not run the club goes to their own home. */
export function officersOnly({
  context,
  params: { orgSlug },
}: {
  context: { organization: { role: string } };
  params: { orgSlug: string };
}) {
  if (!isOfficer(context.organization.role)) throw redirect({ to: "/org/$orgSlug", params: { orgSlug } });
}
