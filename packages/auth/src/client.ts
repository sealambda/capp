import { magicLinkClient, organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { roles } from "./roles.ts";

/** Browser client for the Better Auth endpoints mounted at `/api/auth`. */
export const authClient = createAuthClient({ plugins: [magicLinkClient(), organizationClient({ roles })] });
