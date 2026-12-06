/**
 * Contract tests for the Transport port, as data. Every adapter runs them, so the
 * in-memory adapter and the one over sockets agree. A law is an Effect that fails with
 * {@link LawBroken}, so this module needs no test runner.
 *
 * @packageDocumentation
 */
import { Effect, Fiber, Scheduler, Schema, Stream } from "effect";
import type { Scope } from "effect";

import { maxReceivedBytes } from "../transport.ts";
import type { LinkEvent, TransportService } from "../transport.ts";
import type { TestIrcd } from "./memory-transport.ts";

/** A law did not hold. */
export class LawBroken extends Schema.TaggedError<LawBroken, { readonly brand: unique symbol }>()(
  "LawBroken",
  {
    actual: Schema.String,
    expected: Schema.String,
    what: Schema.String,
  }
) {}

/** One law, checked against a fresh harness. */
export interface Law<Harness, E> {
  readonly name: string;
  readonly check: (harness: Harness) => Effect.Effect<void, E | LawBroken, Scope.Scope>;
}

/**
 * Checks one law against a fresh harness, in its own Scope. A law that waits for
 * something that never comes fails after thirty seconds rather than hanging, long enough
 * that a loaded machine does not fail it.
 * @param law - The law to check.
 * @param make - Makes a fresh harness.
 * @returns An Effect that succeeds if the law holds.
 */
export const holds = <Harness, E, M>(
  law: Law<Harness, E>,
  make: Effect.Effect<Harness, M, Scope.Scope>
): Effect.Effect<void, E | M | LawBroken> =>
  make.pipe(
    Effect.flatMap(law.check),
    Effect.asVoid,
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () =>
        Effect.fail(
          new LawBroken({
            actual: "nothing yet",
            expected: "done",
            what: `${law.name}, within thirty seconds`,
          })
        ),
    })
  );

const same = (what: string, actual: string, expected: string) =>
  actual === expected ? Effect.void : Effect.fail(new LawBroken({ actual, expected, what }));

const text = new TextDecoder();
const bytes = new TextEncoder();

const inOrder = <A, B, E, R>(
  items: Iterable<A>,
  f: (item: A, index: number) => Effect.Effect<B, E, R>
) =>
  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach takes the iterable first; it has no thisArg.
  Effect.forEach(items, f);

const collect = <A, E>(stream: Stream.Stream<A, E>) => Stream.runCollect(stream);

/** A Transport, and the far end of it for the laws to play. */
export interface TransportHarness {
  readonly transport: TransportService;
  readonly ircd: TestIrcd;
}

const address = { host: "irc.test", port: 6697, tls: true };

const showEvent = (event: LinkEvent) => {
  if (event._tag === "Received") {
    return `Received ${text.decode(event.bytes)}`;
  }

  if (event._tag === "Closed") {
    return `Closed ${event.reason}`;
  }

  return event._tag;
};

const showEvents = (events: readonly LinkEvent[]) => events.map(showEvent).join(" | ");

/** The laws every Transport adapter keeps. */
export const transportLaws: readonly Law<TransportHarness, never>[] = [
  {
    check: ({ ircd, transport }) =>
      Effect.gen(function* () {
        const link = yield* transport.dial(address);
        const call = yield* ircd.accept;

        yield* call.open;
        yield* call.say(bytes.encode(":irc.test NOTICE * :one"));
        yield* call.say(bytes.encode(":irc.test NOTICE * :two"));
        yield* call.close("Ended");
        const events = yield* collect(link.events);

        yield* same(
          "events",
          showEvents(events),
          "Opened | Received :irc.test NOTICE * :one | Received :irc.test NOTICE * :two | Closed Ended"
        );
      }),
    name: "reports Opened, then each Line, then Closed once, and ends",
  },
  {
    check: ({ ircd, transport }) =>
      Effect.gen(function* () {
        const link = yield* transport.dial(address);
        const call = yield* ircd.accept;

        yield* call.open;
        yield* link.send(bytes.encode("CAP LS 302\r\n"));
        const heard = yield* call.heard;

        yield* same("heard", text.decode(heard), "CAP LS 302\r\n");
      }),
    name: "carries Lines to the Ircd as they were sent",
  },
  {
    check: ({ ircd, transport }) =>
      Effect.gen(function* () {
        const link = yield* transport.dial(address);
        const call = yield* ircd.accept;

        yield* call.open;
        yield* link.hangup;
        yield* call.close("Reset");
        yield* link.send(bytes.encode("QUIT\r\n"));
        const events = yield* collect(link.events);

        yield* same("events", showEvents(events), "Opened | Closed HungUp");
      }),
    name: "ends with HungUp when asked, and ignores anything after",
  },
  {
    check: ({ ircd, transport }) =>
      // Interrupt a hangup at every point between two operations. A second hangup then ends the Connection, with one Closed, wherever the
      // first was stopped.
      inOrder(
        Array.from({ length: 40 }, (_, steps) => steps),
        (steps) =>
          Effect.gen(function* () {
            const link = yield* transport.dial(address);
            const call = yield* ircd.accept;

            yield* call.open;
            const hangingUp = yield* Effect.forkChild(link.hangup);

            for (let step = 0; step < steps; step += 1) {
              yield* Effect.yieldNow;
            }

            yield* Fiber.interrupt(hangingUp);
            yield* link.hangup;
            const events = yield* collect(link.events);

            yield* same(
              `events after ${steps} steps`,
              showEvents(events),
              "Opened | Closed HungUp"
            );
          }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 3))
      ),
    name: "ends once, however a hangup is interrupted",
  },
  {
    check: ({ ircd, transport }) =>
      Effect.gen(function* () {
        const link = yield* transport.dial(address);
        const call = yield* ircd.accept;

        yield* call.close("Refused");
        const events = yield* collect(link.events);

        yield* same("events", showEvents(events), "Closed Refused");
      }),
    name: "reports a dial that fails as Closed, with no Opened",
  },
  {
    check: ({ ircd, transport }) =>
      Effect.gen(function* () {
        const link = yield* transport.dial(address);
        const call = yield* ircd.accept;

        yield* call.open;
        yield* call.say(new Uint8Array());
        yield* call.say(bytes.encode("PING :x"));
        yield* call.close("Ended");
        const events = yield* collect(link.events);

        yield* same("events", showEvents(events), "Opened | Received PING :x | Closed Ended");
      }),
    name: "skips an empty Line",
  },
  {
    check: ({ ircd, transport }) =>
      Effect.gen(function* () {
        const link = yield* transport.dial(address);
        const call = yield* ircd.accept;
        const long = bytes.encode(`:irc.test NOTICE * :${"x".repeat(maxReceivedBytes)}`);

        yield* call.open;
        yield* call.say(long);
        yield* call.close("Ended");
        const events = yield* collect(link.events);
        const lengths = events.map((event) => (event._tag === "Received" ? event.bytes.length : 0));
        const cut = events.find((event) => event._tag === "Received");

        yield* same("lengths", lengths.join(","), `0,${maxReceivedBytes},0`);
        yield* same(
          "start kept",
          cut?._tag === "Received" ? text.decode(cut.bytes.slice(0, 20)) : "",
          text.decode(long.slice(0, 20))
        );
      }),
    name: "cuts a Line longer than maxReceivedBytes, keeping its start",
  },
];
