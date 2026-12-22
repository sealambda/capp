import { createStart } from "@tanstack/react-start";
import { securityHeadersMiddleware } from "./server/headers.ts";

export const startInstance = createStart(() => ({ requestMiddleware: [securityHeadersMiddleware] }));
