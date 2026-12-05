/**
 * Module data: the service a Daemon composes, and the routes that serve it. What goes over
 * the wire is in `@iirc/module-data/contract`.
 *
 * @packageDocumentation
 */
export type { Held, Scoped } from "./module-data.ts";

export { layerModuleData, ModuleData } from "./module-data.ts";

export { moduleDataHandlers } from "./routes.ts";
