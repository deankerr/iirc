/**
 * The pure IRC client for one Network: its inputs, outputs, and what it reports, as the
 * rest of this package reaches them.
 *
 * @packageDocumentation
 */
export type { Client, Inspection, Step } from "./client.ts";

export { client } from "./core.ts";

export { IrcdAddress, NetworkConfiguration } from "./configuration.ts";

export { ConnectionId, Instant, IntentId, SendableMessageId, TimerId } from "./ids.ts";

export {
  Action,
  CloseReason,
  Input,
  Lookup,
  SayKind,
  UnfilledReason,
  UnsentLine,
} from "./input.ts";

export type { LookResult, News, RefusedReason } from "./news.ts";

export { Output, timers } from "./output.ts";

export type { TimerTable } from "./output.ts";
