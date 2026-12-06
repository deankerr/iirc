/**
 * IRC, as one module: a Network is made, told things, followed, and asked what it knows,
 * and everything from the bytes on its Connections to what happened there is behind that.
 * What it reaches the world through is the Transport, which `@iirc/irc/bun` provides over
 * sockets and `@iirc/irc/testing` in memory.
 *
 * @packageDocumentation
 */
export { DecodersMissing, defaultStopTimeout, makeNetwork } from "./network.ts";

export type {
  ActOutcome,
  Acting,
  Looking,
  LookOutcome,
  Network,
  NetworkInspection,
  NetworkOptions,
  SayOutcome,
  Saying,
  SayRefusal,
  StepRefusal,
} from "./network.ts";

export { CredentialUnavailable, NetworkStopped } from "./driver.ts";

export type { Happened, HeldConnection, NetworkStatus, Reveal } from "./driver.ts";

export { maxReceivedBytes, Transport } from "./transport.ts";

export type { ClientCertificate, Link, LinkEvent, TransportService } from "./transport.ts";

export type { Pacing } from "./outbox/outbox.ts";

export { CredentialName } from "./protocol/line.ts";

// What a Network is told, and what it tells: the Client's own words for them.

export {
  credentialsOf,
  IrcdAddress,
  Login,
  NetworkConfiguration,
  WantedChannel,
} from "./client/configuration.ts";

export {
  CapName,
  ConnectionId,
  FeatureName,
  Instant,
  IntentId,
  MessageId,
  SendableMessageId,
  TimerId,
} from "./client/ids.ts";

export { Action, CloseReason, Lookup, ModeRequest, SayKind } from "./client/input.ts";

export type { Inspection, StsPolicy } from "./client/client.ts";

export type { TimerTable } from "./client/output.ts";

export type {
  ActionWhere,
  Activity,
  Attempted,
  ChannelEntry,
  Ctcp,
  EndReason,
  IgnoredReason,
  LookRefusal,
  LookResult,
  MaskEntry,
  ModeChange,
  Named,
  NamesEntry,
  News,
  OtherReply,
  Ours,
  PartialReason,
  Profile,
  ProfileActual,
  ProfileChannel,
  RefusedAction,
  RefusedReason,
  StandardReply,
  Where,
  WhoEntry,
} from "./client/news.ts";

export type {
  Casemapping,
  ChannelKnowledge,
  ChannelModeKinds,
  ChannelView,
  Fact,
  Knowledge,
  KnownFact,
  MaskList,
  MemberKnowledge,
  PartialFact,
  Provenance,
  Rank,
  SessionKnowledge,
  Standing,
  StaleFact,
  Topic,
  UnknownFact,
  UserKnowledge,
} from "./client/known.ts";
