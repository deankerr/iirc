/**
 * A Transport in memory, whose Ircd a test plays, the laws every Transport adapter keeps,
 * and the kit that plays a transcript through a Client. Production code never imports
 * this.
 *
 * @packageDocumentation
 */
// The transcript kit, which plays a scenario through a Client.

export { atom, describeNews, describeOutput } from "../client/testing/index.ts";

export { replayFresh, FreshReplayMismatchError } from "../client/testing/index.ts";

export type { ClientModule } from "../client/testing/index.ts";

export { deactivates, inert, LawBrokenError, refines, replays } from "../client/testing/index.ts";

export type { Deactivation, LawFeature, Subject } from "../client/testing/index.ts";

export { impurity } from "../client/testing/index.ts";

export {
  checkReplay,
  play,
  replay,
  ReplayMismatchError,
  ScenarioError,
  snapshot,
  TranscriptMismatchError,
} from "../client/testing/index.ts";

export type { Played, Scenario, Snapshot } from "../client/testing/index.ts";

export { across, configured, floorIsupport, joined, registered } from "../client/testing/index.ts";

export type { Joining, Overrides, Registration } from "../client/testing/index.ts";

export { scripted } from "../client/testing/index.ts";

export type { Scripted, ScriptedState } from "../client/testing/index.ts";

export { epoch, parse, print, printItem, writeInstant } from "../client/testing/index.ts";

export type { Change, Item, Owner, ParseError } from "../client/testing/index.ts";

// The Transport in memory, and its laws.

export { holds, LawBroken, transportLaws } from "./laws.ts";

export type { Law, TransportHarness } from "./laws.ts";

export { makeMemoryTransport } from "./memory-transport.ts";

export type { MemoryTransport, TestCall, TestIrcd } from "./memory-transport.ts";
