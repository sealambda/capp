import { demo } from "@capp/api/testing";
import { createAppContext } from "~/server/context.ts";

/** Signs in through Better Auth and returns the session as a `cookie` header value, as a browser would send it. */
export async function sessionCookie(email: string, password: string = demo.password) {
  const { auth } = createAppContext(new Headers());
  const { headers } = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  return headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}
