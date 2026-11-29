/**
 * The Runtime's Outbox: each Connection's Lines leave at pace, `PING` and `PONG` first,
 * and what never leaves comes back to the Client as `Unsent`. Shutdown says `QUIT`
 * through the Client and hangs up within its bound.
 */
import { ConnectionId, Instant } from "@iirc/client";
import type { Client, Input, Output } from "@iirc/client";
import { configured, scripted } from "@iirc/client/testing";
import type { Scripted } from "@iirc/client/testing";
import { CredentialName, encode, isRejected, privmsg, quit } from "@iirc/protocol/line";
import type { OutboundLine, Rejected } from "@iirc/protocol/line";
import { Clock, Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { NetworkId } from "./journal.ts";
import type { Entry } from "./journal.ts";
import { entries, epoch, outline, runTest, settle, startRuntime } from "./testing/harness.ts";
import type { World } from "./testing/harness.ts";
import type { TestCall } from "./testing/memory-transport.ts";

const libera = NetworkId.make("libera");
const configuration = configured();
const ircd = { host: "irc.test", port: 6697, tls: true };
const first = ConnectionId.make(1);
const text = new TextDecoder();

const line = (built: OutboundLine | Rejected): OutboundLine => {
  if (isRejected(built)) {
    throw new Error(`a test Line was rejected: ${built.reason}`);
  }

  return built;
};

const dial: Output = { _tag: "Dial", connection: first, ircd };

const say = (index: number): Output => ({
  _tag: "Send",
  connection: first,
  line: line(privmsg("#iirc", `line ${index}`)),
});

const says = (count: number, from = 1): readonly Output[] =>
  Array.from({ length: count }, (_, index) => say(from + index));

const hangup: Output = { _tag: "Hangup", connection: first };
const sendQuit: Output = { _tag: "Send", connection: first, line: line(quit()) };

const inputs = (all: readonly Entry[]): readonly Input[] =>
  all.flatMap(({ record }) => (record._tag === "Input" ? [record.input] : []));

// A Line as the far end would read it, without its line ending.
const textOf = (sent: OutboundLine): string => {
  const bytes = encode(sent);

  return isRejected(bytes) ? bytes.reason : text.decode(bytes).trimEnd();
};

// The text of each Unsent Line, by input.
const unsentOf = (all: readonly Entry[]): readonly (readonly string[])[] =>
  inputs(all).flatMap((input) =>
    input._tag === "Unsent"
      ? [
          input.outputs.map((output) =>
            output._tag === "Send" ? textOf(output.line) : output.line._tag
          ),
        ]
      : []
  );

// Every Line the far end has heard so far, without waiting for more.
const heardNow = (call: TestCall): Effect.Effect<readonly string[]> =>
  Effect.gen(function* () {
    yield* settle;
    const heard: string[] = [];

    for (;;) {
      const next = yield* Effect.raceFirst(
        call.heard.pipe(Effect.map((bytes) => text.decode(bytes).trimEnd())),
        settle.pipe(Effect.as(undefined))
      );

      if (next === undefined) {
        return heard;
      }

      heard.push(next);
    }
  });

// Starts a Runtime with a scripted Client, configures it, and opens its one Connection.
const opened = <S>(world: World, client: Client<S>, options = {}) =>
  Effect.gen(function* () {
    const started = yield* startRuntime(world, client, options);

    yield* started.runtime.configure(libera, configuration);
    const call = yield* world.memory.ircd.accept;

    yield* call.open;

    return { ...started, call };
  });

const script = (...steps: readonly Scripted[]): readonly Scripted[] => [
  { outputs: [dial], when: "Configured" },
  ...steps,
];

describe("pacing", () => {
  it("sends a burst of 5, then one Line every 2 s, and shows the queue", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, runtime } = yield* opened(
          world,
          scripted(script({ outputs: says(8), when: "Opened" }))
        );

        const burst = yield* heardNow(call);
        const queue = (yield* runtime.inspect(libera)).connections;

        yield* TestClock.adjust(1999);
        const early = yield* heardNow(call);

        yield* TestClock.adjust(1);
        const second = yield* heardNow(call);

        yield* TestClock.adjust(4000);

        return { burst, early, queue, rest: yield* heardNow(call), second };
      })
    );

    expect(result).toStrictEqual({
      burst: [
        "PRIVMSG #iirc :line 1",
        "PRIVMSG #iirc :line 2",
        "PRIVMSG #iirc :line 3",
        "PRIVMSG #iirc :line 4",
        "PRIVMSG #iirc :line 5",
      ],
      early: [],
      queue: [{ connection: first, nextAt: Instant.make(epoch + 2000), queued: 3 }],
      rest: ["PRIVMSG #iirc :line 7", "PRIVMSG #iirc :line 8"],
      second: ["PRIVMSG #iirc :line 6"],
    });
  });

  it("reveals a Credential when its Line's turn comes, not when it is queued", async () => {
    const heard = await runTest((world) =>
      Effect.gen(function* () {
        const credential = CredentialName.make("server");

        const pass: Output = {
          _tag: "SendSecret",
          connection: first,
          line: { _tag: "Pass", credential },
        };

        yield* world.vault.hold(credential, Redacted.make("old"));

        const { call } = yield* opened(
          world,
          scripted(script({ outputs: [...says(5), pass], when: "Opened" }))
        );

        yield* heardNow(call);
        yield* world.vault.hold(credential, Redacted.make("new"));
        yield* TestClock.adjust(2000);

        return yield* heardNow(call);
      })
    );

    expect(heard).toStrictEqual(["PASS new"]);
  });
});

describe("Unsent", () => {
  it("steps what never left before the Closed of a Connection the Ircd ended", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call } = yield* opened(
          world,
          scripted(
            script({ outputs: says(8), when: "Opened" }, { when: "Unsent" }, { when: "Closed" })
          )
        );

        yield* heardNow(call);
        yield* call.close("Reset");
        yield* settle;
        const all = yield* entries(world.journal);

        return { outline: (yield* outline(world.journal)).slice(4), unsent: unsentOf(all) };
      })
    );

    expect(result).toStrictEqual({
      outline: ["5 libera Unsent", "6 libera Closed"],
      unsent: [["PRIVMSG #iirc :line 6", "PRIVMSG #iirc :line 7", "PRIVMSG #iirc :line 8"]],
    });
  });

  it("drains at pace after a Hangup, then drops what is left but the QUIT, and hangs up", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call } = yield* opened(
          world,
          scripted(
            script(
              { outputs: [...says(10), sendQuit, hangup], when: "Opened" },
              { when: "Unsent" },
              { when: "Closed" }
            )
          )
        );

        const burst = (yield* heardNow(call)).length;

        yield* TestClock.adjust(4999);
        const drained = yield* heardNow(call);

        yield* TestClock.adjust(1);
        const last = yield* heardNow(call);

        yield* settle;
        const all = yield* entries(world.journal);
        const closed = inputs(all).find((input) => input._tag === "Closed");

        return {
          burst,
          closed,
          drained,
          last,
          outline: (yield* outline(world.journal)).slice(4),
          unsent: unsentOf(all),
        };
      })
    );

    expect(result).toStrictEqual({
      burst: 5,
      closed: {
        _tag: "Closed",
        at: Instant.make(epoch + 5000),
        connection: first,
        reason: "HungUp",
      },
      drained: ["PRIVMSG #iirc :line 6", "PRIVMSG #iirc :line 7"],
      last: ["QUIT"],
      outline: ["5 libera Unsent", "6 libera Closed"],
      unsent: [["PRIVMSG #iirc :line 8", "PRIVMSG #iirc :line 9", "PRIVMSG #iirc :line 10"]],
    });
  });
});

describe("shutdown", () => {
  it("steps a Stopping, sends the Client's QUIT, and hangs up within the bound", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, close } = yield* opened(
          world,
          scripted(
            script(
              { when: "Opened" },
              { outputs: [sendQuit, hangup], when: "Stopping" },
              { when: "Closed" }
            )
          )
        );

        yield* settle;
        const before = yield* Clock.currentTimeMillis;

        yield* close;

        return {
          elapsed: (yield* Clock.currentTimeMillis) - before,
          heard: yield* heardNow(call),
          outline: yield* outline(world.journal),
        };
      })
    );

    expect(result).toStrictEqual({
      elapsed: 0,
      heard: ["QUIT"],
      outline: [
        "1 libera Configured",
        "2 libera of 1: Dial",
        "3 libera Opened",
        "4 libera Stopping",
        "5 libera of 4: Send Hangup",
        "6 libera Closed",
      ],
    });
  });

  it("does the same when the fiber that closes it was interrupted, as a signal stops a process", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, closeInterrupted } = yield* opened(
          world,
          scripted(
            script(
              { when: "Opened" },
              { outputs: [sendQuit, hangup], when: "Stopping" },
              { when: "Closed" }
            )
          )
        );

        yield* settle;
        const before = yield* Clock.currentTimeMillis;

        yield* closeInterrupted;

        return {
          elapsed: (yield* Clock.currentTimeMillis) - before,
          heard: yield* heardNow(call),
          outline: yield* outline(world.journal),
        };
      })
    );

    expect(result).toStrictEqual({
      elapsed: 0,
      heard: ["QUIT"],
      outline: [
        "1 libera Configured",
        "2 libera of 1: Dial",
        "3 libera Opened",
        "4 libera Stopping",
        "5 libera of 4: Send Hangup",
        "6 libera Closed",
      ],
    });
  });
});

describe("at the edges: shutdown, a full queue, and long SASL responses", () => {
  it("bounds shutdown across Networks even when the Transport's hangup never returns", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        // Every hangup hangs: only closing the Connection's Scope can end it.
        const stuck: World = {
          ...world,
          memory: {
            ...world.memory,
            transport: {
              dial: (address) =>
                Effect.map(world.memory.transport.dial(address), (link) => ({
                  ...link,
                  hangup: Effect.never,
                })),
            },
          },
        };

        const networks = ["one", "two", "three"].map((name) => NetworkId.make(name));

        const { close, runtime } = yield* startRuntime(
          stuck,
          scripted(script({ when: "Opened" }, { outputs: [sendQuit, hangup], when: "Stopping" })),
          { stopTimeout: 1000 }
        );

        const calls: TestCall[] = [];

        for (const each of networks) {
          yield* runtime.configure(each, configuration);
          const call = yield* world.memory.ircd.accept;

          yield* call.open;
          calls.push(call);
        }

        yield* settle;
        const before = yield* Clock.currentTimeMillis;

        // The harness moves the TestClock by the bound once, so a stop that took longer,
        // or stopped the Networks one after another, would never finish.
        yield* close;

        const ended: string[] = [];

        for (const call of calls) {
          ended.push((yield* Effect.exit(call.say(new TextEncoder().encode("hi"))))._tag);
        }

        return { elapsed: (yield* Clock.currentTimeMillis) - before, ended };
      })
    );

    expect(result).toStrictEqual({ elapsed: 1000, ended: ["Failure", "Failure", "Failure"] });
  });
});
