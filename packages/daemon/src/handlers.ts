/**
 * The handlers of {@link DaemonApi}: each operation, over the Runtime and the Vault, with
 * its errors mapped to the contract's, plus the key check, request validation, and the
 * body limit.
 *
 * @packageDocumentation
 */
import {
  Authorization,
  Caller,
  ConfigurationChanged,
  DaemonApi,
  InvalidRequest,
  JournalFailed,
  LifeChanged,
  NetworkId as WireNetworkId,
  NetworkStopped,
  NotAChannel,
  NotInChannel,
  OptionsChanged,
  RequestValidation,
  Sequence as WireSequence,
  TimelinesFailed,
  TimelinesKept,
  Unwell,
  Unauthorized,
  UnknownNetwork,
  UnknownTimeline,
  StorageUnavailable,
  VaultFailed,
  ownerValueKept,
  windowLimit,
} from "@iirc/api";
import type {
  LookQuery,
  NewsEvent,
  OptionsEvent,
  ProjectionEvent,
  TailEvent,
  TimelineChangesEvent,
  UploadId,
  WindowQuery,
} from "@iirc/api";
import { IntentId } from "@iirc/client";
import { credentialsHandlers } from "@iirc/credentials";
import { CredentialsGroup } from "@iirc/credentials/contract";
import { moduleDataHandlers } from "@iirc/module-data";
import { ModuleDataGroup } from "@iirc/module-data/contract";
import { Runtime } from "@iirc/runtime";
import type { NetworkStopped as RuntimeNetworkStopped } from "@iirc/runtime";
import { NetworkId, Sequence } from "@iirc/runtime/journal";
import type { Journal, JournalFailed as RuntimeJournalFailed } from "@iirc/runtime/journal";
import type { VaultFailed as RuntimeVaultFailed } from "@iirc/runtime/vault";
import { TimelineStore } from "@iirc/timeline-store";
import type { Anchor, Changed, TimelineStoreFailed, Window } from "@iirc/timeline-store";
import type { TimelineId } from "@iirc/timelines";
import { Uploads } from "@iirc/uploads";
import {
  ByteSize,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Random,
  Schedule,
  SchemaIssue,
  Stream,
} from "effect";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiMiddleware } from "effect/http-api";

import { Following } from "./away-when-closed.ts";
import { ApiKeys } from "./keys.ts";
import { readTimeline } from "./marking.ts";
import type { MarkingFailed } from "./marking.ts";
import { membersPage, rankOrder } from "./members.ts";
import { OwnerConfiguration, optionValueJson } from "./options.ts";
import type { OptionsChangedSince } from "./options.ts";
import { Projector } from "./projector.ts";
import type { Progress } from "./projector.ts";
import { Tail } from "./tail.ts";
import {
  channelHeader,
  dropped,
  gap,
  happened,
  knowledge,
  looked,
  member,
  networkInspection,
  networkStatus,
  projection,
  removal,
  throughOf,
  timeline,
  timelineItem,
  tombstone,
  versionOf,
  windowGap,
} from "./wire.ts";
import type { LookPage } from "./wire.ts";

/** The largest request body the API reads. Anything larger is refused before it is read. */
/**
 * Which page of a `Channels` result a request asked for, or the first without one.
 * @param query - The request's query.
 * @returns The page.
 */
const lookPage = (query: LookQuery): LookPage => ({
  limit: query.limit ?? windowLimit.default,
  offset: query.offset ?? 0,
});

export const maxBodySize = ByteSize.mebibytes(1);

/** How often a stream a Frontend follows says it is alive while nothing happens. */
export class Heartbeat extends Context.Reference<Duration.Duration>("@iirc/daemon/Heartbeat", {
  defaultValue: () => Duration.seconds(15),
}) {}

/**
 * Completes once the Daemon begins to stop. Never, unless given. A stream a Frontend
 * follows ends there, since it would otherwise never end, and serving, which waits for
 * requests in flight, would cut it as an error.
 */
export class Stopping extends Context.Reference<Effect.Effect<void>>("@iirc/daemon/Stopping", {
  defaultValue: () => Effect.never,
}) {}

/**
 * A stream as a Frontend follows it: its events, a heartbeat while nothing happens, and
 * an end when the events end or the Daemon begins to stop.
 * @param events - What the stream is of.
 * @param heartbeat - The event that says it is alive.
 * @returns The stream.
 */
const followed = <A, E, R>(events: Stream.Stream<A, E, R>, heartbeat: NoInfer<A>) =>
  Effect.gen(function* () {
    const every = yield* Heartbeat;
    const stopping = yield* Stopping;

    const heartbeats = Stream.fromSchedule(Schedule.spaced(every)).pipe(
      Stream.map(() => heartbeat)
    );

    return Stream.merge(events, heartbeats, { haltStrategy: "left" }).pipe(
      Stream.interruptWhen(stopping)
    );
  });

const networkStopped = (network: WireNetworkId, error: RuntimeNetworkStopped, intent?: IntentId) =>
  new NetworkStopped({
    network,
    outcome: "Uncertain",
    reason: error.reason,
    ...(intent !== undefined && { intent }),
  });

const journalFailed = (error: RuntimeJournalFailed) => new JournalFailed({ reason: error.reason });

const vaultFailed = (error: RuntimeVaultFailed) => new VaultFailed({ reason: error.reason });

const unknownNetwork = (error: { readonly network: NetworkId }) =>
  new UnknownNetwork({ network: error.network });

const timelinesFailed = (error: TimelineStoreFailed) =>
  new TimelinesFailed({ reason: error.reason });

// Why a Timeline could not be marked by its id, as the contract says it.
const markingFailed = (error: MarkingFailed) => {
  switch (error._tag) {
    case "TimelineUnknown": {
      return new UnknownTimeline({ timeline: error.timeline });
    }

    case "NetworkStopped": {
      return networkStopped(WireNetworkId.make(error.network), error);
    }

    case "TimelineStoreFailed": {
      return timelinesFailed(error);
    }

    case "JournalFailed": {
      return journalFailed(error);
    }

    default: {
      return error satisfies never;
    }
  }
};

// 128 bits from Effect's Random, as hex. An intent id is unique, not secret. The Daemon
// names it rather than the Runtime, so a `NetworkStopped` can say which to ask `said` about.
const intentId = Effect.map(
  Effect.all(Array.from({ length: 8 }, () => Random.nextIntBetween(0, 0xff_ff))),
  (parts) => IntentId.make(parts.map((part) => part.toString(16).padStart(4, "0")).join(""))
);

// Messages that never quote what was sent, since a request can carry a Credential's value.
const leafHook: SchemaIssue.LeafHook = (issue) =>
  Predicate.hasProperty(issue, "input")
    ? {
        Forbidden: "Forbidden operation",
        InvalidType: "Has the wrong type",
        InvalidValue: "Is not a valid value",
        MissingKey: "Missing key",
        OneOf: "Expected exactly one member to match",
        UnexpectedKey: "Expected no excess property",
      }[issue._tag]
    : SchemaIssue.defaultLeafHook(issue);

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({ leafHook });

const segment = (part: PropertyKey | { readonly key: PropertyKey }): string | number => {
  const key = Predicate.hasProperty(part, "key") ? part.key : part;

  return Predicate.isNumber(key) ? key : String(key);
};

// Only what a Frontend sent can be a bad request. A response that will not encode is the
// Daemon's fault, and keeps its 500.
const requestValidation = HttpApiMiddleware.layerSchemaErrorTransform(RequestValidation, (error) =>
  error.kind === "Body" || error.kind === "ResponseHeaders"
    ? Effect.fail(error)
    : Effect.fail(
        new InvalidRequest({
          issues: formatIssues(error.cause.issue).issues.map((issue) => ({
            message: issue.message,
            path: [error.kind.toLowerCase(), ...(issue.path ?? []).map(segment)],
          })),
        })
      )
);

const authorization = Layer.effect(
  Authorization,
  Effect.gen(function* () {
    const keys = yield* ApiKeys;

    return {
      bearer: (handler, { credential }) =>
        Effect.gen(function* () {
          const found = yield* keys.verify(credential);

          if (Option.isNone(found)) {
            return yield* new Unauthorized();
          }

          return yield* Effect.provideService(handler, Caller, { key: found.value.name });
        }),
    };
  })
);

// Unwell while the projector is stopped, naming it and never its reason, which can hold a
// path and is a Frontend's to read with a key.
const health = HttpApiBuilder.group(
  DaemonApi,
  "health",
  Effect.fn(function* (handlers) {
    const projector = yield* Projector;

    return handlers.handle("health", () =>
      projector.status.pipe(
        Effect.flatMap((status) =>
          status._tag === "Running"
            ? Effect.succeed({ _tag: "Well" as const })
            : Effect.fail(new Unwell({ part: "projector" }))
        )
      )
    );
  })
);

const networks = HttpApiBuilder.group(
  DaemonApi,
  "networks",
  Effect.fn(function* (handlers) {
    const runtime = yield* Runtime;

    return handlers
      .handle("list", () =>
        runtime.lives.pipe(
          Effect.map((all) =>
            Array.from(all, ([network, living]) =>
              living._tag === "Kept"
                ? ({ _tag: "Kept", life: living.life, network } as const)
                : ({
                    _tag: "Live",
                    life: living.life,
                    network,
                    status: networkStatus(living.status),
                  } as const)
            )
          )
        )
      )
      .handle("configure", ({ params, payload, query }) =>
        runtime
          .configure(
            NetworkId.make(params.network),
            payload,
            query.ifSequence === undefined || query.ifSequence === 0
              ? query.ifSequence
              : Sequence.make(query.ifSequence)
          )
          .pipe(
            Effect.map((sequence) => ({ sequence })),
            Effect.catchTags({
              ConfigurationChanged: (error) =>
                Effect.fail(
                  new ConfigurationChanged({ network: params.network, sequence: error.sequence })
                ),
              NetworkStopped: (error) => Effect.fail(networkStopped(params.network, error)),
              TimelinesKept: () => Effect.fail(new TimelinesKept({ network: params.network })),
            })
          )
      )
      .handle("remove", ({ params, query }) =>
        runtime.remove(NetworkId.make(params.network), { keep: query.keep, life: query.life }).pipe(
          Effect.map(({ life, sequence }) => ({ life, sequence })),
          Effect.catchTags({
            JournalFailed: (error) => Effect.fail(journalFailed(error)),
            LifeChanged: (error) =>
              Effect.fail(new LifeChanged({ life: error.life, network: params.network })),
            NetworkStopped: (error) => Effect.fail(networkStopped(params.network, error)),
            UnknownNetwork: (error) => Effect.fail(unknownNetwork(error)),
            VaultFailed: (error) => Effect.fail(vaultFailed(error)),
          })
        )
      )
      .handle("configuration", ({ params }) =>
        runtime.configuration(NetworkId.make(params.network)).pipe(Effect.mapError(unknownNetwork))
      )
      .handle("say", ({ params, payload }) =>
        Effect.gen(function* () {
          const intent = payload.intent ?? (yield* intentId);

          return yield* runtime
            .say(NetworkId.make(params.network), {
              answers: payload.answers,
              intent,
              kind: payload.kind,
              target: payload.target,
              text: payload.text,
            })
            .pipe(
              Effect.catchTags({
                NetworkStopped: (error) =>
                  Effect.fail(networkStopped(params.network, error, intent)),
                UnknownNetwork: (error) => Effect.fail(unknownNetwork(error)),
              })
            );
        })
      )
      .handle("act", ({ params, payload }) =>
        Effect.gen(function* () {
          const intent = payload.intent ?? (yield* intentId);

          return yield* runtime
            .act(NetworkId.make(params.network), { action: payload.action, intent })
            .pipe(
              Effect.catchTags({
                NetworkStopped: (error) =>
                  Effect.fail(networkStopped(params.network, error, intent)),
                UnknownNetwork: (error) => Effect.fail(unknownNetwork(error)),
              })
            );
        })
      )
      .handle("said", ({ params }) =>
        runtime.said(NetworkId.make(params.network), params.intent).pipe(
          Effect.map(
            Option.match({
              onNone: () => ({ _tag: "NotJournaled" }) as const,
              onSome: (sequence) => ({ _tag: "Journaled", sequence }) as const,
            })
          ),
          Effect.mapError(journalFailed)
        )
      )
      .handle("look", ({ params, payload, query }) =>
        Effect.gen(function* () {
          const intent = payload.intent ?? (yield* intentId);

          return yield* runtime
            .look(NetworkId.make(params.network), { intent, lookup: payload.lookup })
            .pipe(
              Effect.map((outcome) => looked(outcome, lookPage(query))),
              Effect.catchTags({
                NetworkStopped: (error) =>
                  Effect.fail(networkStopped(params.network, error, intent)),
                UnknownNetwork: (error) => Effect.fail(unknownNetwork(error)),
              })
            );
        })
      )
      .handle("looked", ({ params, query }) =>
        runtime.looked(NetworkId.make(params.network), params.intent).pipe(
          Effect.map(
            Option.match({
              onNone: () => ({ _tag: "NotJournaled" }) as const,
              onSome: (outcome) => looked(outcome, lookPage(query)),
            })
          ),
          Effect.mapError(journalFailed)
        )
      )
      .handle("read", ({ params, payload }) =>
        runtime
          .read(NetworkId.make(params.network), { read: payload.read, target: payload.target })
          .pipe(
            Effect.map((sequence) => ({ sequence })),
            Effect.catchTags({
              NetworkStopped: (error) => Effect.fail(networkStopped(params.network, error)),
              UnknownNetwork: (error) => Effect.fail(unknownNetwork(error)),
            })
          )
      )
      .handle("retry", ({ params }) =>
        runtime.retry(NetworkId.make(params.network)).pipe(
          Effect.map((sequence) => ({ sequence })),
          Effect.catchTags({
            NetworkStopped: (error) => Effect.fail(networkStopped(params.network, error)),
            UnknownNetwork: (error) => Effect.fail(unknownNetwork(error)),
          })
        )
      )
      .handle("known", ({ params }) =>
        runtime
          .known(NetworkId.make(params.network))
          .pipe(Effect.map(knowledge), Effect.mapError(unknownNetwork))
      )
      .handle("inspect", ({ params }) =>
        runtime
          .inspect(NetworkId.make(params.network))
          .pipe(Effect.map(networkInspection), Effect.mapError(unknownNetwork))
      );
  })
);

const news = HttpApiBuilder.group(
  DaemonApi,
  "news",
  Effect.fn(function* (handlers) {
    const runtime = yield* Runtime;
    const following = yield* Following;

    return handlers.handle("follow", ({ headers, query }) =>
      Effect.suspend(() => {
        // A reconnecting `EventSource` sends `Last-Event-ID` with the URL it first used,
        // so the header is the later place and wins.
        const after = headers["last-event-id"] ?? query.after ?? 0;

        const happenings = runtime.news(after === 0 ? {} : { after: Sequence.make(after) }).pipe(
          Stream.map((one): NewsEvent => ({
            data: happened(one),
            event: "happened",
            id: one.sequence,
          })),
          Stream.mapError(journalFailed)
        );

        // A Frontend following News is open, for as long as it follows.
        return followed(following.follow(happenings), { data: {}, event: "heartbeat" });
      })
    );
  })
);

/**
 * How many things one event of the Timelines' changes holds at most: a page of whole steps,
 * or one step bigger than that given as overflowed.
 */
export class ChangesPage extends Context.Reference<number>("@iirc/daemon/ChangesPage", {
  defaultValue: () => 500,
}) {}

/**
 * Where a window is read from: the one place a query gives, or the latest without one.
 * @param query - The window's query, which gives at most one place.
 * @returns The anchor.
 */
const anchorOf = (query: WindowQuery): Anchor => {
  if (query.around !== undefined) {
    return { _tag: "Around", position: query.around };
  }

  if (query.after !== undefined) {
    return { _tag: "After", position: query.after };
  }

  return { _tag: "Before", position: query.before };
};

/**
 * The positions a window spans, open on a side with nothing more beyond it, so the Gaps
 * read with it include one before its first item or after its last, split at its items.
 * A window read before or after a cursor reaches the cursor on that side, so it gives the
 * run of Gaps between its items and the cursor too: those that ended before the cursor, or
 * began after it, since one that reaches the cursor is the window's holding the cursor's
 * item.
 * @param window - The window.
 * @param anchor - Where it was read from.
 * @returns The range of positions to find Gaps in, the items' positions, and the cursor.
 */
const spanOf = (window: Window, anchor: Anchor) => {
  const at = window.items.map((item) => item.position);
  const first = window.items[0]?.position;
  const last = window.items.at(-1)?.position;

  if (anchor._tag === "Before" && anchor.position !== undefined && window.later) {
    return {
      at,
      endedBefore: anchor.position,
      from: window.earlier ? (first ?? anchor.position) : undefined,
    };
  }

  if (anchor._tag === "After" && window.earlier) {
    return {
      at,
      beganAfter: anchor.position,
      to: window.later ? (last ?? anchor.position) : undefined,
    };
  }

  return {
    at,
    from: window.earlier ? (first ?? anchor.position) : undefined,
    to: window.later ? (last ?? anchor.position) : undefined,
  };
};

/**
 * Whether something was last changed by a step.
 * @param sequence - The step.
 * @returns Whether a thing's last change was that step.
 */
const at =
  (sequence: number) =>
  ({ changed }: { readonly changed: number }) =>
    changed === sequence;

/**
 * What changed, one event for each step, in order, each list in the order the store gives,
 * or the one step too big for a page, as overflowed.
 * @param changed - What the store says changed.
 * @param version - The projection version it was folded by.
 * @returns The events.
 */
const eventsOf = (changed: Changed, version: number): readonly TimelineChangesEvent[] => {
  if (changed.overflowed !== undefined) {
    const { sequence, timelines: touched } = changed.overflowed;

    return [
      {
        data: { sequence: WireSequence.make(sequence), timelines: touched ?? null },
        event: "overflowed",
        id: { sequence, version },
      },
    ];
  }

  const sequences = [
    ...new Set(
      [
        ...changed.timelines,
        ...changed.items,
        ...changed.merged,
        ...changed.dropped,
        ...changed.removals,
        ...changed.gaps,
      ].map((each) => each.changed)
    ),
  ].toSorted((left, right) => left - right);

  return sequences.map((sequence): TimelineChangesEvent => ({
    data: {
      dropped: changed.dropped.filter(at(sequence)).map(dropped),
      gaps: changed.gaps.filter(at(sequence)).map(gap),
      items: changed.items.filter(at(sequence)).map(timelineItem),
      merged: changed.merged.filter(at(sequence)).map(tombstone),
      removals: changed.removals.filter(at(sequence)).map(removal),
      sequence: WireSequence.make(sequence),
      timelines: changed.timelines.filter(at(sequence)).map(timeline),
    },
    event: "changed",
    id: { sequence, version },
  }));
};

/**
 * Where a follower of the changes is: the projection version it holds, or `undefined` when
 * it holds nothing yet, the last sequence it has, whether it has read all there was, and
 * the projector's progress it last woke on, or `undefined` before it has waited.
 */
interface Place {
  readonly version: number | undefined;
  readonly after: number;
  readonly wait: boolean;
  readonly seen: Progress | undefined;
}

const timelines = HttpApiBuilder.group(
  DaemonApi,
  "timelines",
  Effect.fn(function* (handlers) {
    const runtime = yield* Runtime;
    const following = yield* Following;
    const store = yield* TimelineStore;
    const projector = yield* Projector;
    const page = yield* ChangesPage;
    // What marking a Timeline by its id reads and writes.
    const marking = yield* Effect.context<Runtime | TimelineStore | Journal>();

    // A Network removed with its Timelines kept is still known to them.
    const known = (network: WireNetworkId) =>
      runtime.lives.pipe(
        Effect.flatMap((all) =>
          all.has(NetworkId.make(network))
            ? Effect.void
            : Effect.fail(new UnknownNetwork({ network }))
        )
      );

    // A Channel's Timeline, and the Channel as the Client knows it now, found by the
    // Timeline's name folded with the Connection's casemapping, or none when the Client
    // holds no such Channel.
    const channelOf = (id: TimelineId) =>
      Effect.gen(function* () {
        const found = yield* store.timeline(id).pipe(Effect.mapError(timelinesFailed));

        if (Option.isNone(found)) {
          return yield* new UnknownTimeline({ timeline: id });
        }

        const timeline = found.value;

        if (timeline.kind !== "Channel") {
          return yield* new NotAChannel({ kind: timeline.kind, timeline: timeline.id });
        }

        const view = yield* runtime
          .channel(NetworkId.make(timeline.network), timeline.name)
          .pipe(Effect.catchTag("UnknownNetwork", () => Effect.succeedNone));

        return { timeline, view };
      });

    // Waits until the projector says anything other than what was last seen: a step folded,
    // or the store reset to a version, whatever its sequence. It never polls the store.
    const progressSince = (seen: Progress | undefined) =>
      projector.folded.pipe(
        Stream.filter(
          (now) =>
            seen === undefined || now.version !== seen.version || now.through !== seen.through
        ),
        Stream.runHead,
        Effect.map(Option.getOrUndefined)
      );

    // Each page is read in one transaction, with the version and `through` it was read at.
    // A place this projection cannot resume from, of another version or ahead of what was
    // folded, is reset to where the store is. With nothing more to read, it waits until the
    // projector says anything new, a step folded or a reset, and reads again, so a reset the
    // store's sequence never passes again is still seen.
    const changesFrom = (first: Place) =>
      Stream.paginate(first, (place: Place) =>
        Effect.gen(function* () {
          const seen = place.wait ? yield* progressSince(place.seen) : place.seen;

          const read = yield* store.consistent(store.changedAfter(place.after, page));
          const version = versionOf(read.version);
          const through = read.through ?? 0;

          if (place.version !== undefined && (place.version !== version || place.after > through)) {
            const reset: TimelineChangesEvent = {
              data: { through: throughOf(read.through), version },
              event: "reset",
            };

            return [[reset], Option.some({ after: through, seen, version, wait: false })] as const;
          }

          const changed = read.value;

          return [
            eventsOf(changed, version),
            Option.some({
              after: changed.through ?? place.after,
              seen,
              version,
              wait: !changed.more,
            }),
          ] as const;
        })
      );

    return handlers
      .handle("list", ({ params, query }) =>
        Effect.gen(function* () {
          yield* known(params.network);

          const status = yield* projector.status;
          const limit = query.limit ?? windowLimit.default;

          // One more than the page, to say whether more follow.
          const read = yield* store
            .consistent(store.timelines(params.network, { after: query.after, limit: limit + 1 }))
            .pipe(Effect.mapError(timelinesFailed));

          return {
            more: read.value.length > limit,
            projection: projection(status),
            through: throughOf(read.through),
            timelines: read.value.slice(0, limit).map(timeline),
            version: versionOf(read.version),
          };
        })
      )
      .handle("window", ({ params, query }) =>
        Effect.gen(function* () {
          const anchor = anchorOf(query);

          const read = yield* store
            .consistent(
              store.window(params.timeline, anchor, query.limit ?? windowLimit.default).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.succeedNone,
                    onSome: (window) =>
                      store
                        .collapsedGaps(window.network, spanOf(window, anchor))
                        .pipe(Effect.map((gaps) => Option.some({ gaps, window }))),
                  })
                )
              )
            )
            .pipe(Effect.mapError(timelinesFailed));

          if (Option.isNone(read.value)) {
            return yield* new UnknownTimeline({ timeline: params.timeline });
          }

          const { gaps, window } = read.value.value;

          return {
            earlier: window.earlier,
            gaps: gaps.map(windowGap),
            items: window.items.map(timelineItem),
            later: window.later,
            network: WireNetworkId.make(window.network),
            through: throughOf(read.through),
            timeline: window.timeline,
            version: versionOf(read.version),
          };
        })
      )
      .handle("channel", ({ params }) =>
        Effect.map(channelOf(params.timeline), ({ timeline, view }) =>
          channelHeader(timeline, Option.getOrUndefined(view))
        )
      )
      .handle("members", ({ params, query }) =>
        Effect.gen(function* () {
          const { timeline, view } = yield* channelOf(params.timeline);
          const known = Option.getOrUndefined(view);

          if (known?.channel.standing !== "Joined") {
            return yield* new NotInChannel({
              standing: known?.channel.standing ?? null,
              timeline: timeline.id,
            });
          }

          const page = membersPage(known, {
            after: query.after,
            limit: query.limit ?? windowLimit.default,
            prefix: query.prefix,
          });

          const order = rankOrder(known);

          return {
            members: page.members.map((one) => member(one, order)),
            more: page.next !== undefined,
            network: WireNetworkId.make(timeline.network),
            next: page.next ?? null,
            timeline: timeline.id,
          };
        })
      )
      .handle("locate", ({ params, query }) =>
        Effect.gen(function* () {
          yield* known(params.network);

          const limit = query.limit ?? windowLimit.default;

          // One more than the page, to say whether more follow.
          const read = yield* store
            .consistent(
              store.locate(params.network, params.sequence, {
                after: query.after,
                limit: limit + 1,
              })
            )
            .pipe(Effect.mapError(timelinesFailed));

          const items = read.value.slice(0, limit);
          const last = items.at(-1);
          const more = read.value.length > limit && last !== undefined;

          return {
            items: items.map(timelineItem),
            more,
            next: more ? { position: last.position, timeline: last.timeline } : null,
            through: throughOf(read.through),
            version: versionOf(read.version),
          };
        })
      )
      .handle("search", ({ query }) =>
        Effect.gen(function* () {
          if (query.network !== undefined) {
            yield* known(query.network);
          }

          const limit = query.limit ?? windowLimit.default;

          // The Timeline, when one is named, is found in the same state the search reads,
          // and one more than the page is read, to say whether more follow.
          const read = yield* store
            .consistent(
              Effect.gen(function* () {
                const { timeline } = query;

                const unknown =
                  timeline !== undefined && Option.isNone(yield* store.timeline(timeline))
                    ? timeline
                    : undefined;

                return {
                  found:
                    unknown === undefined
                      ? yield* store.search({
                          after: query.after,
                          from: query.from,
                          limit: limit + 1,
                          network: query.network,
                          since: query.since,
                          text: query.text,
                          timeline,
                          until: query.until,
                        })
                      : [],
                  unknown,
                };
              })
            )
            .pipe(Effect.mapError(timelinesFailed));

          if (read.value.unknown !== undefined) {
            return yield* new UnknownTimeline({ timeline: read.value.unknown });
          }

          const items = read.value.found.slice(0, limit);
          const last = items.at(-1);
          const more = read.value.found.length > limit && last !== undefined;

          return {
            items: items.map(timelineItem),
            more,
            next: more ? { position: last.position, timeline: last.timeline } : null,
            through: throughOf(read.through),
            version: versionOf(read.version),
          };
        })
      )
      .handle("read", ({ params, payload }) =>
        readTimeline(params.timeline, payload.read).pipe(
          Effect.map((sequence) => ({ sequence })),
          Effect.mapError(markingFailed),
          Effect.provideContext(marking)
        )
      )
      .handle("projection", () =>
        followed(
          projector.statuses.pipe(
            Stream.map((now): ProjectionEvent => ({ data: projection(now), event: "projection" }))
          ),
          { data: {}, event: "heartbeat" }
        )
      )
      .handle("changes", ({ headers, query }) =>
        Effect.suspend(() => {
          // As for News, the header comes with the URL first used, so it wins.
          const resume = headers["last-event-id"] ?? query.after;

          const first: Place =
            resume === undefined
              ? { after: 0, seen: undefined, version: undefined, wait: false }
              : { after: resume.sequence, seen: undefined, version: resume.version, wait: false };

          const changes: Stream.Stream<TimelineChangesEvent, TimelinesFailed> = changesFrom(
            first
          ).pipe(Stream.mapError(timelinesFailed));

          // The Timelines' changes are News folded, so a Frontend following them is open too.
          return followed(following.follow(changes), { data: {}, event: "heartbeat" });
        })
      );
  })
);

const optionsChanged = (error: OptionsChangedSince) =>
  new OptionsChanged({ sequence: error.sequence });

// A value is parsed by its option's Schema before it is journaled, and journaled in its
// encoding, so the Journal holds only values the Schema takes.
const options = HttpApiBuilder.group(
  DaemonApi,
  "options",
  Effect.fn(function* (handlers) {
    const owner = yield* OwnerConfiguration;

    return handlers
      .handle("read", () => owner.inForce)
      .handle("set", ({ params, payload, query }) =>
        Effect.gen(function* () {
          const value = ownerValueKept(params.option, payload.value);

          if (value === undefined) {
            return yield* new InvalidRequest({
              issues: [
                { message: `Is not a value of ${params.option}`, path: ["payload", "value"] },
              ],
            });
          }

          const sequence = yield* owner.change(
            {
              _tag: "OptionSet",
              option: params.option,
              value: optionValueJson(params.option, value),
            },
            query.ifSequence
          );

          return { sequence };
        }).pipe(
          Effect.catchTags({
            JournalFailed: (error) => Effect.fail(journalFailed(error)),
            OptionsChangedSince: (error) => Effect.fail(optionsChanged(error)),
          })
        )
      )
      .handle("unset", ({ params, query }) =>
        owner.change({ _tag: "OptionUnset", option: params.option }, query.ifSequence).pipe(
          Effect.map((sequence) => ({ sequence })),
          Effect.catchTags({
            JournalFailed: (error) => Effect.fail(journalFailed(error)),
            OptionsChangedSince: (error) => Effect.fail(optionsChanged(error)),
          })
        )
      )
      .handle("changes", ({ headers, query }) =>
        Effect.suspend(() => {
          const after = headers["last-event-id"] ?? query.after;

          // Each event is the options whole, so one newer than `after` says all a Frontend
          // missed. Without `after`, the options now come first, whatever their sequence.
          const changed = owner.changes.pipe(
            Stream.filter((now) => after === undefined || now.sequence > after),
            Stream.map((now): OptionsEvent => ({ data: now, event: "changed", id: now.sequence }))
          );

          return followed(changed, { data: {}, event: "heartbeat" });
        })
      );
  })
);

// The Tail is read whole, or followed: the Daemon it is of first, then the lines held after
// `after`, then each as it is logged. A line's number is its id, within one Daemon.
const tail = HttpApiBuilder.group(
  DaemonApi,
  "tail",
  Effect.fn(function* (handlers) {
    const kept = yield* Tail;

    return handlers
      .handle("read", () => kept.read)
      .handle("changes", ({ headers, query }) =>
        Effect.suspend(() => {
          // As for News, the header comes with the URL first used, so it wins.
          const after = headers["last-event-id"] ?? query.after;

          const lines = kept
            .follow(after)
            .pipe(Stream.map((line): TailEvent => ({ data: line, event: "line", id: line.n })));

          const daemon = Stream.succeed<TailEvent>({ data: kept.daemon, event: "daemon" });

          return followed<TailEvent, never, never>(lines, { data: {}, event: "heartbeat" }).pipe(
            Effect.map((rest) => Stream.concat(daemon, rest))
          );
        })
      );
  })
);

/**
 * Whether a request is an upload, whose body only its handler reads.
 * @param request - The request.
 * @returns Whether it is.
 */
const isUpload = (request: HttpServerRequest.HttpServerRequest) =>
  request.method === "POST" && request.url.split("?")[0] === "/api/uploads";

/**
 * The attributes of a span about one Upload.
 * @param id - The Upload.
 * @returns The span's options.
 */
const about = (id: UploadId) => ({ attributes: { "upload.id": id } });

// An upload's body is read by its handler alone, as a stream, which no limit but
// Uploads' `maxSize` bounds. An upload in flight when the Daemon begins to stop is cut off,
// so it never holds up serving's stop. Each request is a span of its own inside the one
// the server makes, named for what it does and carrying the Upload it is about.
const uploads = HttpApiBuilder.group(
  DaemonApi,
  "uploads",
  Effect.fn(function* (handlers) {
    const held = yield* Uploads;

    return (
      handlers
        .handleRaw("upload", ({ query, request }) =>
          Effect.gen(function* () {
            const stopping = yield* Stopping;

            // A request with no body at all, as an empty one may come, has no stream to read,
            // so it is an empty upload rather than a failure of the stream.
            const body =
              request.source instanceof Request && request.source.body === null
                ? Stream.empty
                : request.stream.pipe(Stream.orDie);

            // The upload runs in a fiber of its own, so that cutting it off never waits for it:
            // a store write whose body is fully read cannot be stopped, and nothing bounds how
            // long the store takes to answer it. Its interruption is forked off, so neither this
            // answer nor serving's stop nor any Layer's closing awaits it.
            const fiber = yield* Effect.forkDetach(
              held.upload(body, Option.fromUndefinedOr(query.name))
            );

            const stopped = Effect.andThen(
              stopping,
              Effect.fail(new StorageUnavailable({ reason: "the daemon is stopping" }))
            );

            const kept = yield* Effect.raceFirst(Fiber.join(fiber), stopped).pipe(
              Effect.onExit((exit) =>
                Exit.isSuccess(exit) ? Effect.void : Effect.forkDetach(Fiber.interrupt(fiber))
              )
            );

            yield* Effect.annotateCurrentSpan({
              "upload.id": kept.id,
              "upload.size": kept.size,
              "upload.type": kept.type,
            });

            return kept;
          }).pipe(
            Effect.withSpan("api.uploads.upload", {
              attributes: { "upload.name": query.name ?? "" },
            })
          )
        )
        .handle("list", ({ query }) =>
          held.list(query).pipe(
            Effect.withSpan("api.uploads.list", {
              attributes: {
                "uploads.kind": query.kind ?? "",
                "uploads.search": query.search ?? "",
                "uploads.sort": query.sort ?? "newest",
              },
            })
          )
        )
        .handle("status", () => held.status.pipe(Effect.withSpan("api.uploads.status")))
        .handle("storage", () => held.storage.pipe(Effect.withSpan("api.uploads.storage")))
        .handle("get", ({ params }) =>
          held.get(params.id).pipe(Effect.withSpan("api.uploads.get", about(params.id)))
        )
        .handle("rename", ({ params, payload }) =>
          held.rename(params.id, payload.name).pipe(
            Effect.withSpan("api.uploads.rename", {
              attributes: { "upload.id": params.id, "upload.name": payload.name },
            })
          )
        )
        .handle("delete", ({ params }) =>
          held.delete(params.id).pipe(Effect.withSpan("api.uploads.delete", about(params.id)))
        )
        // Answered as the link listener answers them, safety headers, ranges and all.
        .handleRaw("file", ({ params, request }) =>
          held
            .serve(params.id, "file", request.headers)
            .pipe(Effect.withSpan("api.uploads.file", about(params.id)))
        )
        .handleRaw("thumbnail", ({ params, request }) =>
          held
            .serve(params.id, "thumbnail", request.headers)
            .pipe(Effect.withSpan("api.uploads.thumbnail", about(params.id)))
        )
    );
  })
);

/**
 * The uploads group, with the key check and request validation, needing the uploads
 * service and the keys.
 */
export const UploadsHandlers = uploads.pipe(
  Layer.provideMerge(Layer.mergeAll(requestValidation, authorization))
);

// A body over the limit is refused unread, and Bun's graceful stop waits for a client
// still sending one, so the 413 closes its Connection rather than hold up the Daemon's
// shutdown. The limit's error reaches here as a defect. An upload answered with an error may
// have left its body unread too, so it closes its Connection likewise.
const bodyLimit = HttpRouter.middleware(
  (app) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      const response = yield* app.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, maxBodySize),
        Effect.catchDefect((defect) =>
          defect instanceof HttpServerError.HttpServerError &&
          defect.reason._tag === "RequestParseError" &&
          defect.reason.reason === "BodyTooLarge"
            ? Effect.succeed(HttpServerResponse.empty({ status: 413 }))
            : Effect.die(defect)
        )
      );

      return response.status === 413 || (isUpload(request) && response.status >= 400)
        ? HttpServerResponse.setHeader(response, "connection", "close")
        : response;
    }),
  { global: true }
);

// `/api/uploads/<id>/file` and `/api/uploads/<id>/thumbnail`.
const servedPath = /^\/api\/uploads\/[^/]+\/(?:file|thumbnail)$/u;

// An Upload's bytes the store could not give are never kept by a cache, as at an Upload's
// link. The contract's errors carry no headers, so this is set on the way out.
const servedUnavailable = HttpRouter.middleware(
  (app) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const response = yield* app;

      return response.status === 503 && servedPath.test(request.url.split("?")[0] ?? "")
        ? HttpServerResponse.setHeader(response, "cache-control", "no-store")
        : response;
    }),
  { global: true }
);

/**
 * The handler groups, with the key check and request validation, needing the Runtime, the
 * Timeline store and its projector, the options, the count of Frontends open,
 * the Tail, and the keys.
 */
export const ApiHandlers = Layer.mergeAll(
  health,
  networks,
  news,
  timelines,
  options,
  uploads,
  tail
).pipe(Layer.provideMerge(Layer.mergeAll(requestValidation, authorization)));

/**
 * Module data's API and the Credentials', beside the Daemon's own rather than groups of it,
 * under the same prefix and asked with the same keys.
 */
class DataApi extends HttpApi.make("iirc-data")
  .add(ModuleDataGroup.middleware(Authorization))
  .add(CredentialsGroup.middleware(Authorization))
  .middleware(RequestValidation)
  .prefix("/api") {}

const DataRoutes = HttpApiBuilder.layer(DataApi).pipe(
  Layer.provide(
    HttpApiBuilder.group(DataApi, "data", (handlers) =>
      moduleDataHandlers.pipe(
        Effect.map((data) =>
          handlers
            .handle("all", data.all)
            .handle("schemas", data.schemas)
            .handle("scope", data.scope)
            .handle("set", data.set)
            .handle("unset", data.unset)
        )
      )
    )
  ),
  // A value arrives `Redacted` and goes straight to the Credentials, and nothing comes back
  // but names.
  Layer.provide(
    HttpApiBuilder.group(DataApi, "credentials", (handlers) =>
      credentialsHandlers.pipe(
        Effect.map((credentials) =>
          handlers
            .handle("list", credentials.list)
            .handle("set", credentials.set)
            .handle("forget", credentials.forget)
        )
      )
    )
  ),
  Layer.provide(Layer.mergeAll(requestValidation, authorization))
);

/** The API, as routes on the enclosing `HttpRouter`, with the body limit. */
export const ApiRoutes = HttpApiBuilder.layer(DaemonApi).pipe(
  Layer.provide(ApiHandlers),
  Layer.merge(DataRoutes),
  Layer.merge(bodyLimit),
  Layer.merge(servedUnavailable)
);
