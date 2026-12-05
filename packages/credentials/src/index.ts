/**
 * Credentials: the service a Daemon composes, and what its routes do. What goes over the
 * wire is in `@iirc/credentials/contract`.
 *
 * @packageDocumentation
 */
export type { Scoped } from "./credentials.ts";

export { Credentials, layerCredentials } from "./credentials.ts";

export { credentialsHandlers } from "./routes.ts";
