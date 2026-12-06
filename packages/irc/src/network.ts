/**
 * A Network: one IRC service, from the bytes on its Connections to what happened there.
 * It is made from a Configuration and a way to reveal the Credentials that names, and it
 * is then told things, followed, and asked what it knows. It keeps nothing: one made
 * again starts from its Configuration alone, and whoever made it decides what is worth
 * remembering of what it told them.
 *
 * @packageDocumentation
 */
import { Duration, Effect, Exit, Fiber, Option, Random, Ref, Schema, Scope, Stream } from "effect";

import { client as realClient, IntentId } from "./client/index.ts";
import type {
  Action,
  Client,
  Input,
  Inspection,
  Instant,
  Lookup,
  LookResult,
  NetworkConfiguration,
  News,
  RefusedReason,
  SayKind,
  SendableMessageId,
  TimerTable,
} from "./client/index.ts";
import type { ChannelView, Knowledge } from "./client/known.ts";
import {
  awaitLookup,
  halt,
  heldConnections,
  startDriving,
  stopGracefully,
  tell,
} from "./driver.ts";
import type {
  Happened,
  HeldConnection,
  NetworkStatus,
  NetworkStopped,
  Ports,
  Reveal,
} from "./driver.ts";
import { defaultCapacity, defaultPacing } from "./outbox/outbox.ts";
import type { Pacing } from "./outbox/outbox.ts";
import { FallbackEncoding, missingDecoders } from "./protocol/line.ts";
import { Transport } from "./transport.ts";

/**
 * This runtime cannot decode some fallback encodings, so it would read a Line's bytes as
 * other text than they were. No Network is made.
 */
export class DecodersMissing extends Schema.TaggedError<
  DecodersMissing,
  { readonly brand: unique symbol }
>()("DecodersMissing", { missing: Schema.Array(FallbackEncoding) }) {}

/** What the Owner can say to a Target. */
export interface Saying {
  /** The id of the Message it answers, which the Client sends where the Session carries tags. */
  readonly answers?: SendableMessageId | undefined;
  readonly kind: SayKind;
  readonly target: string;
  readonly text: string;
  /**
   * The intent id to say it under, which the News it leads to carries. Left out, the
   * Network names one. A caller that names its own keeps it unique for the Network.
   */
  readonly intent?: IntentId | undefined;
}

/** What the Owner does on a Network besides saying something. */
export interface Acting {
  readonly action: Action;
  /** The intent id to act under, as a `say`'s. Left out, the Network names one. */
  readonly intent?: IntentId | undefined;
}

/** What the Owner looks up on a Network. */
export interface Looking {
  readonly lookup: Lookup;
  /** The intent id to look up under, as a `say`'s. Left out, the Network names one. */
  readonly intent?: IntentId | undefined;
}

/**
 * Why the Client refused a `say` or an `act` in the step that took it: no Session, no Line
 * can carry it, or for a ban by account, the User's account is not known or is none.
 */
export type StepRefusal = Exclude<RefusedReason, { readonly _tag: "Rejected" | "Unsent" }>;

/** Why the Client refused a `say` in the step that took it: no Session, or no Line can carry it. */
export type SayRefusal = Extract<StepRefusal, { readonly _tag: "Offline" | "Unsendable" }>;

/**
 * What a `say` answers: stepped and its Message reported, or refused by the Client in that
 * same step. A refusal that comes later, `Rejected` or `Unsent`, comes as News.
 */
export type SayOutcome =
  | { readonly _tag: "Said"; readonly intent: IntentId }
  | { readonly _tag: "Refused"; readonly intent: IntentId; readonly reason: SayRefusal };

/**
 * What an `act` answers: stepped and its Lines queued to leave, or refused by the Client in
 * that same step. What comes later, the Ircd's error tied to it as `Rejected`, or
 * `Unsent`, comes as News.
 */
export type ActOutcome =
  | { readonly _tag: "Acted"; readonly intent: IntentId }
  | { readonly _tag: "Refused"; readonly intent: IntentId; readonly reason: StepRefusal };

/**
 * What a `look` answers: its result, which may say the Client refused it, or `Pending`
 * when none came within the bound, in which case it comes as `LookedUp` News under the
 * intent if it comes at all.
 */
export type LookOutcome =
  | { readonly _tag: "LookedUp"; readonly intent: IntentId; readonly result: LookResult }
  | { readonly _tag: "Pending"; readonly intent: IntentId };

/** A Network as it stands, for agents and debugging. */
export interface NetworkInspection {
  /** Whether it is running, or why it stopped. */
  readonly status: NetworkStatus;
  /** The Client's own inspection. */
  readonly client: Inspection;
  /** The Connections held, each with how many Lines wait to leave, and when the next may. */
  readonly connections: readonly HeldConnection[];
  /** The timers set. */
  readonly timers: TimerTable;
}

/** What a Network is made from. Everything but the first two has a default. */
export interface NetworkOptions {
  /** What the Owner wants of the Network, whole. */
  readonly configuration: NetworkConfiguration;
  /** Gives the value of a Credential the Configuration names. */
  readonly reveal: Reveal;
  /** How fast Lines may leave each Connection. By default a burst of 5, then one every 2 s. */
  readonly pacing?: Pacing | undefined;
  /** How many Lines may wait for one Connection. By default 1,000. */
  readonly outboxCapacity?: number | undefined;
  /** How long a hang-up lets queued Lines leave at pace before it hangs up anyway. By default 5 s. */
  readonly hangupDrain?: Duration.Input | undefined;
  /** How long closing waits for the Network's Connections to close. By default 5 s. */
  readonly stopTimeout?: Duration.Input | undefined;
  /**
   * How long a `look` waits for its result once it is stepped, before it answers
   * `Pending`. By default 35 s, past the Client's own 30 s for a reply to end, so a reply
   * that never ends still answers with what came.
   */
  readonly lookTimeout?: Duration.Input | undefined;
}

/** How long a hang-up drains by default. */
const defaultHangupDrain: Duration.Duration = Duration.seconds(5);

/** How long closing waits for Connections to close by default. */
export const defaultStopTimeout: Duration.Duration = Duration.seconds(5);

/** How long a `look` waits for its result by default. */
const defaultLookTimeout: Duration.Duration = Duration.seconds(35);

const millisOf = (input: Duration.Input | undefined, fallback: Duration.Duration): number =>
  Duration.toMillis(input === undefined ? fallback : Duration.fromInputUnsafe(input));

/**
 * One Network, for as long as the Scope it was made in is open. Whatever it is told fails
 * with `NetworkStopped` once it has stopped, which a closed Scope or a defect makes it.
 */
export interface Network {
  /**
   * Replaces the Configuration, whole, and waits until the Client has taken it in. What
   * that changes on the Network, such as a Channel to join or leave, follows.
   */
  readonly configure: (configuration: NetworkConfiguration) => Effect.Effect<void, NetworkStopped>;
  /** Says something to a Target, and waits until it is stepped. */
  readonly say: (saying: Saying) => Effect.Effect<SayOutcome, NetworkStopped>;
  /** Does something on the Network, and waits until it is stepped. */
  readonly act: (acting: Acting) => Effect.Effect<ActOutcome, NetworkStopped>;
  /** Asks the Network something, and waits for its result, for at most `lookTimeout`. */
  readonly look: (looking: Looking) => Effect.Effect<LookOutcome, NetworkStopped>;
  /** Tries connecting now, cutting a wait short. */
  readonly retry: Effect.Effect<void, NetworkStopped>;
  /**
   * What happened, from the first step the Network took: each element is one step's News,
   * in order. It is read once, by one reader, which misses nothing however late it
   * starts, and it ends once the Network has stopped. What is not yet read is held, with
   * no bound, so whoever makes a Network follows it.
   */
  readonly news: Stream.Stream<Happened>;
  /** What the Network's Client knows now. */
  readonly known: Effect.Effect<Knowledge>;
  /**
   * What is known now of one Channel, by its name as the Connection's casemapping folds
   * it, or none when the Client holds no such Channel. It costs what that Channel holds.
   */
  readonly channel: (name: string) => Effect.Effect<Option.Option<ChannelView>>;
  /** The Network as it stands: whether it is running, its Client, Connections and timers. */
  readonly inspect: Effect.Effect<NetworkInspection>;
}

// 128 bits from Effect's Random, as hex. An intent id is unique, not secret.
const intentId = Effect.map(
  Effect.all(Array.from({ length: 8 }, () => Random.nextIntBetween(0, 0xff_ff))),
  (parts) => IntentId.make(parts.map((part) => part.toString(16).padStart(4, "0")).join(""))
);

const isSayRefusal = (reason: StepRefusal): reason is SayRefusal =>
  reason._tag === "Offline" || reason._tag === "Unsendable";

// The refusal of a `Say` or an `Act` in its own step's News, if any.
const refusalIn = (news: readonly News[], intent: IntentId): StepRefusal | undefined => {
  for (const one of news) {
    if (
      one._tag === "Refused" &&
      one.intent === intent &&
      one.reason._tag !== "Rejected" &&
      one.reason._tag !== "Unsent"
    ) {
      return one.reason;
    }
  }

  return undefined;
};

/**
 * Makes a Network that drives the Client it is given, which a test gives a scripted one.
 * @param client - The Client to drive.
 * @param options - What the Network is made from.
 * @param missing - The fallback encodings this runtime cannot decode. A seam for tests.
 * @returns The Network.
 */
export const makeNetworkOf = <S>(
  client: Client<S>,
  options: NetworkOptions,
  missing: () => readonly FallbackEncoding[] = missingDecoders
): Effect.Effect<Network, DecodersMissing, Transport | Scope.Scope> =>
  Effect.gen(function* () {
    const absent = missing();

    if (absent.length > 0) {
      return yield* new DecodersMissing({ missing: absent });
    }

    const stopTimeout = millisOf(options.stopTimeout, defaultStopTimeout);

    const ports: Ports<S> = {
      client,
      random: yield* Random.Random,
      reveal: options.reveal,
      timing: {
        capacity: options.outboxCapacity ?? defaultCapacity,
        hangupDrain: millisOf(options.hangupDrain, defaultHangupDrain),
        pacing: options.pacing ?? defaultPacing,
        stopTimeout,
      },
      transport: yield* Transport,
    };

    const lookTimeout = millisOf(options.lookTimeout, defaultLookTimeout);
    // The driver lives in a Scope of its own, closed by the finalizer below once the
    // Network has been stopped gracefully, whatever order the caller's finalizers run in.
    const driving = yield* Scope.make();
    const driven = yield* startDriving(ports).pipe(Scope.provide(driving));

    // Closing steps a `Stopping`, which says `QUIT`, and waits, within the bound, for the
    // Connections to close. Then the driver stops, which closes any Connection left
    // without waiting on it.
    //
    // The waiting is bounded by interrupting it, which a finalizer cannot do, so it runs
    // in a fiber of its own. Making this fiber interruptible instead would end the waiting
    // at once whenever the fiber closing the Scope had itself been interrupted, which is
    // how a signal stops a process: no `Stopping` would be stepped, and no `QUIT` said.
    yield* Effect.addFinalizer(() =>
      Effect.flatMap(
        Effect.forkDetach(
          Effect.andThen(
            Effect.andThen(stopGracefully(driven, stopTimeout), halt(driven)),
            Scope.close(driving, Exit.void)
          )
        ),
        Fiber.await
      )
    );

    const told = (input: (at: Instant) => Input) => Effect.asVoid(tell(driven, input));

    const network: Network = {
      act: (acting) =>
        Effect.gen(function* () {
          const intent = acting.intent ?? (yield* intentId);
          const { action } = acting;
          const { news } = yield* tell(driven, (at) => ({ _tag: "Act", action, at, intent }));
          const reason = refusalIn(news, intent);

          return reason === undefined
            ? ({ _tag: "Acted", intent } as const)
            : ({ _tag: "Refused", intent, reason } as const);
        }),
      channel: (name) =>
        Effect.map(Ref.get(driven.current), ({ state }) =>
          Option.fromUndefinedOr(client.channel(state, name))
        ),
      configure: (configuration) => told((at) => ({ _tag: "Configured", at, configuration })),
      inspect: Effect.gen(function* () {
        const { state, table } = yield* Ref.get(driven.current);
        const status = yield* Ref.get(driven.status);

        return {
          client: client.inspect(state),
          connections: yield* heldConnections(driven),
          status,
          // A stopped Network's timers were stopped with it.
          timers: status._tag === "Running" ? table : new Map(),
        };
      }),
      known: Effect.map(Ref.get(driven.current), ({ state }) => client.known(state)),
      look: (looking) =>
        Effect.gen(function* () {
          const intent = looking.intent ?? (yield* intentId);
          const { lookup } = looking;

          const { result } = yield* awaitLookup(
            driven,
            intent,
            tell(driven, (at) => ({ _tag: "Look", at, intent, lookup })),
            lookTimeout
          );

          return result === undefined
            ? ({ _tag: "Pending", intent } as const)
            : ({ _tag: "LookedUp", intent, result } as const);
        }),
      news: Stream.fromQueue(driven.happened),
      retry: told((at) => ({ _tag: "Retry", at })),
      say: (saying) =>
        Effect.gen(function* () {
          const intent = saying.intent ?? (yield* intentId);
          const { answers, kind, target, text } = saying;

          const { news } = yield* tell(driven, (at): Input => {
            const say: Input = { _tag: "Say", at, intent, kind, target, text };

            return answers === undefined ? say : { ...say, answers };
          });

          const refused = refusalIn(news, intent);
          // The Client refuses a `Say` only as `Offline` or `Unsendable`.
          const reason = refused !== undefined && isSayRefusal(refused) ? refused : undefined;

          return reason === undefined
            ? ({ _tag: "Said", intent } as const)
            : ({ _tag: "Refused", intent, reason } as const);
        }),
    };

    // The Configuration it was made from is the first thing it is told. One that stopped
    // before taking it in says so to whatever it is told next, and in `inspect`.
    yield* Effect.ignore(network.configure(options.configuration));

    return network;
  });

/**
 * Makes a Network, which dials the Ircds its Configuration names at once and stays on
 * the Network until the Scope it was made in closes, which says `QUIT` and waits, within
 * `stopTimeout`, for its Connections to close.
 * @param options - What the Network is made from.
 * @returns The Network.
 */
export const makeNetwork = (
  options: NetworkOptions
): Effect.Effect<Network, DecodersMissing, Transport | Scope.Scope> =>
  makeNetworkOf(realClient, options);
