/**
 * What a Network does with what its Client asks for, seen with a scripted Client: Lines
 * leave byte for byte and at pace, Credentials are revealed as they are used and never
 * shown, timers fire, what never left comes back as `Unsent`, and closing says `QUIT`
 * within its bound.
 */
import { Clock, Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { ConnectionId, Instant, TimerId } from "./client/index.ts";
import type { Client, Input, Output } from "./client/index.ts";
import { configured, scripted } from "./client/testing/index.ts";
import type { Scripted } from "./client/testing/index.ts";
import { CredentialUnavailable } from "./driver.ts";
import type { Reveal } from "./driver.ts";
import { CredentialName, encode, isRejected, nick, privmsg, quit } from "./protocol/line.ts";
import type { OutboundLine, Rejected } from "./protocol/line.ts";
import { epoch, noting, runTest, settle, startNetwork } from "./testing/harness.ts";
import type { Starting, World } from "./testing/harness.ts";
import type { TestCall } from "./testing/memory-transport.ts";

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

const at = (millis: number) => Instant.make(epoch + millis);
const dial: Output = { _tag: "Dial", connection: first, ircd };

const send = (outbound: OutboundLine): Output => ({
  _tag: "Send",
  connection: first,
  line: outbound,
});

const say = (index: number): Output => send(line(privmsg("#iirc", `line ${index}`)));

const says = (count: number, from = 1): readonly Output[] =>
  Array.from({ length: count }, (_, index) => say(from + index));

const hangup: Output = { _tag: "Hangup", connection: first };
const sendQuit: Output = send(line(quit()));

const wake = (timer: string, millis: number | null): Output => ({
  _tag: "Wake",
  at: millis === null ? null : at(millis),
  timer: TimerId.make(timer),
});

// A Line as the far end would read it, without its line ending.
const textOf = (sent: OutboundLine): string => {
  const bytes = encode(sent);

  return isRejected(bytes) ? bytes.reason : text.decode(bytes).trimEnd();
};

// The text of each Unsent Line, by input.
const unsentOf = (inputs: readonly Input[]): readonly (readonly string[])[] =>
  inputs.flatMap((input) =>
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

const script = (...steps: readonly Scripted[]): readonly Scripted[] => [
  { outputs: [dial], when: "Configured" },
  ...steps,
];

// Makes a Network of a scripted Client, and opens its one Connection. `inputs` is what the
// Client was stepped with, as it stands when read.
const opened = <S>(world: World, client: Client<S>, options: Partial<Starting> = {}) =>
  Effect.gen(function* () {
    const noted = noting(client);
    const started = yield* startNetwork(world, noted.client, { configuration, ...options });
    const call = yield* world.memory.ircd.accept;

    yield* call.open;

    return { ...started, call, inputs: noted.inputs };
  });

const tags = (inputs: readonly Input[]) => inputs.map((input) => input._tag);

describe("carrying out", () => {
  it("sends Lines byte-exact, and drops one for a Connection it does not hold", async () => {
    const heard = await runTest((world) =>
      Effect.gen(function* () {
        const elsewhere: Output = {
          _tag: "Send",
          connection: ConnectionId.make(9),
          line: line(privmsg("#nowhere", "lost")),
        };

        const { call } = yield* opened(
          world,
          scripted(
            script({
              outputs: [elsewhere, send(line(privmsg("#iirc", "héllo :) ")))],
              when: "Opened",
            })
          )
        );

        return yield* call.heard;
      })
    );

    expect([...heard]).toStrictEqual([...new TextEncoder().encode("PRIVMSG #iirc :héllo :) \r\n")]);
  });

  it("hangs up, and steps the `Closed HungUp` that follows", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { inputs, network } = yield* opened(
          world,
          scripted(script({ outputs: [hangup], when: "Opened" }, { when: "Closed" }))
        );

        yield* settle;

        return { closed: inputs.at(-1), held: (yield* network.inspect).connections };
      })
    );

    expect(result.closed).toMatchObject({ _tag: "Closed", connection: first, reason: "HungUp" });
    expect(result.held).toStrictEqual([]);
  });

  it("fires a timer at its time, a reset one once, and a cancelled one never", async () => {
    const fired = await runTest((world) =>
      Effect.gen(function* () {
        const noted = noting(
          scripted([
            {
              outputs: [wake("reset", 1000), wake("cancelled", 1000), wake("kept", 1000)],
              when: "Configured",
            },
            { outputs: [wake("reset", 3000), wake("cancelled", null)], when: "Retry" },
            { when: "Fired" },
            { when: "Fired" },
          ])
        );

        const { network } = yield* startNetwork(world, noted.client, { configuration });

        yield* network.retry;
        yield* TestClock.adjust(999);
        yield* settle;
        const early = noted.inputs.length;

        yield* TestClock.adjust(1);
        yield* settle;
        yield* TestClock.adjust(2000);
        yield* settle;
        yield* TestClock.adjust(10_000);
        yield* settle;

        return {
          early,
          fired: noted.inputs.filter((input) => input._tag === "Fired"),
          left: (yield* network.inspect).timers,
        };
      })
    );

    expect(fired).toStrictEqual({
      early: 2,
      fired: [
        { _tag: "Fired", at: at(1000), due: at(1000), timer: "kept" },
        { _tag: "Fired", at: at(3000), due: at(3000), timer: "reset" },
      ],
      left: new Map(),
    });
  });

  it("logs a Line `encode` rejects, and does not send it", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        // A value typed as an OutboundLine that turns unsafe after it was built: the case
        // `encode`, the last guard, exists for.
        const good = line(privmsg("#iirc", "fine"));

        const sneaky = Object.defineProperty({ ...good }, "params", {
          enumerable: true,
          get: () => ["#iirc", "fine\r\nQUIT :injected"],
        });

        const { call } = yield* opened(
          world,
          scripted(script({ outputs: [send(sneaky), send(line(nick("iirc")))], when: "Opened" }))
        );

        const heard = text.decode(yield* call.heard);

        return {
          errors: world.logged
            .filter((logged) => logged.level === "Error")
            .map((logged) => logged.message),
          heard,
        };
      })
    );

    expect(result.heard).toBe("NICK iirc\r\n");
    expect(JSON.stringify(result.errors)).toContain("could not be encoded");
  });
});

describe("a SendSecret", () => {
  const password = CredentialName.make("libera-password");

  const pass: Output = {
    _tag: "SendSecret",
    connection: first,
    line: { _tag: "Pass", credential: password },
  };

  it("is filled with the Credential revealed, sent, and never logged", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        world.held.set(password, "hunter2");

        const { call } = yield* opened(
          world,
          scripted(script({ outputs: [pass, send(line(nick("iirc")))], when: "Opened" }))
        );

        const heard = [text.decode(yield* call.heard), text.decode(yield* call.heard)];

        return { heard, logged: JSON.stringify(world.logged) };
      })
    );

    expect(result.heard).toStrictEqual(["PASS hunter2\r\n", "NICK iirc\r\n"]);
    expect(result.logged).not.toContain("hunter2");
  });

  it("that cannot be filled becomes `Unfilled`, in order, after the rest of the outputs", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const key = CredentialName.make("channel-key");
        const broken = CredentialName.make("cannot-be-read");

        const reveal: Reveal = (name) =>
          name === broken
            ? Effect.fail(new CredentialUnavailable({ reason: "the file is gone" }))
            : world.reveal(name);

        world.held.set(key, "two\r\nlines");

        const { call, inputs } = yield* opened(
          world,
          scripted(
            script(
              {
                outputs: [
                  pass,
                  {
                    _tag: "SendSecret",
                    connection: first,
                    line: { _tag: "JoinWithKey", channel: "#secret", credential: key },
                  },
                  send(line(nick("iirc"))),
                  {
                    _tag: "SendSecret",
                    connection: first,
                    line: {
                      _tag: "AuthenticatePlain",
                      authcid: "iirc",
                      authzid: "iirc",
                      credential: broken,
                    },
                  },
                ],
                when: "Opened",
              },
              { when: "Unfilled" },
              { when: "Unfilled" },
              { when: "Unfilled" }
            )
          ),
          { reveal }
        );

        const heard = text.decode(yield* call.heard);

        yield* settle;

        return {
          heard,
          inputs: tags(inputs),
          unfilled: inputs.flatMap((input) =>
            input._tag === "Unfilled" ? [[input.line._tag, input.reason]] : []
          ),
        };
      })
    );

    expect(result).toStrictEqual({
      heard: "NICK iirc\r\n",
      inputs: ["Configured", "Opened", "Unfilled", "Unfilled", "Unfilled"],
      unfilled: [
        ["Pass", "Missing"],
        ["JoinWithKey", "Unsendable"],
        ["AuthenticatePlain", "Unavailable"],
      ],
    });
  });

  it("is revealed when its Line's turn comes, not when it is queued", async () => {
    const heard = await runTest((world) =>
      Effect.gen(function* () {
        world.held.set(password, "old");

        const { call } = yield* opened(
          world,
          scripted(script({ outputs: [...says(5), pass], when: "Opened" }))
        );

        yield* heardNow(call);
        world.held.set(password, "new");
        yield* TestClock.adjust(2000);

        return yield* heardNow(call);
      })
    );

    expect(heard).toStrictEqual(["PASS new"]);
  });
});

describe("a client certificate", () => {
  const name = CredentialName.make("libera-cert");
  // Distinctive, so a search for it finds the PEM wherever it leaked to.
  const keyBody = "TheKeyBodyNobodyMayEverSee0123456789abcdefghijklmnopqrstuvwxyz";
  const certificateBody = "Q2VydGlmaWNhdGVCb2R5";

  const pem =
    `-----BEGIN CERTIFICATE-----\n${certificateBody}\n-----END CERTIFICATE-----\n` +
    `-----BEGIN PRIVATE KEY-----\n${keyBody}\n-----END PRIVATE KEY-----\n`;

  // Dials with the Network's certificate Credential named, and gives the Ircd's end.
  const dialled = (world: World, reveal: Reveal) =>
    Effect.gen(function* () {
      const client = scripted([{ outputs: [{ ...dial, certificate: name }], when: "Configured" }]);

      yield* startNetwork(world, client, { configuration, reveal });
      const call = yield* world.memory.ircd.accept;

      yield* call.open;
      yield* settle;

      return call;
    });

  it("held is revealed as the Connection is dialled, and presented, and never logged", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        world.held.set(name, pem);

        const call = yield* dialled(world, world.reveal);

        return {
          credential: call.certificate?.credential,
          key: call.certificate === undefined ? undefined : Redacted.value(call.certificate.key),
          logged: JSON.stringify(world.logged),
        };
      })
    );

    expect(result.credential).toBe(name);
    expect(result.key).toContain(keyBody);
    expect(
      [keyBody, certificateBody].filter((secret) => result.logged.includes(secret))
    ).toStrictEqual([]);
  });

  const unusable: readonly [string, Reveal, string][] = [
    ["is not held", () => Effect.succeedNone, "Missing"],
    [
      "cannot be read",
      () => Effect.fail(new CredentialUnavailable({ reason: "the file is gone" })),
      "Unavailable",
    ],
    [
      "is not a certificate",
      () => Effect.succeedSome(Redacted.make(`junk ${keyBody}`)),
      "NoCertificate",
    ],
  ];

  it.each(unusable)(
    "that %s dials without one, and logs only the Credential's name and why",
    async (_, reveal, reason) => {
      const result = await runTest((world) =>
        Effect.gen(function* () {
          const call = yield* dialled(world, reveal);

          return {
            certificate: call.certificate,
            warned: world.logged
              .filter((one) => one.level === "Warn")
              .map((one) => JSON.stringify(one.message)),
          };
        })
      );

      expect(result.certificate).toBeUndefined();
      expect(
        result.warned.filter((one) => one.includes("libera-cert") && one.includes(reason))
      ).toHaveLength(1);
      expect(result.warned.join("\n")).not.toContain(keyBody);
    }
  );
});

describe("pacing", () => {
  it("sends a burst of 5, then one Line every 2 s, and shows the queue", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, network } = yield* opened(
          world,
          scripted(script({ outputs: says(8), when: "Opened" }))
        );

        const burst = yield* heardNow(call);
        const queue = (yield* network.inspect).connections;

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
});

describe("Unsent", () => {
  it("steps what never left before the Closed of a Connection the Ircd ended", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, inputs } = yield* opened(
          world,
          scripted(
            script({ outputs: says(8), when: "Opened" }, { when: "Unsent" }, { when: "Closed" })
          )
        );

        yield* heardNow(call);
        yield* call.close("Reset");
        yield* settle;

        return { inputs: tags(inputs).slice(2), unsent: unsentOf(inputs) };
      })
    );

    expect(result).toStrictEqual({
      inputs: ["Unsent", "Closed"],
      unsent: [["PRIVMSG #iirc :line 6", "PRIVMSG #iirc :line 7", "PRIVMSG #iirc :line 8"]],
    });
  });

  it("drains at pace after a Hangup, then drops what is left but the QUIT, and hangs up", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, inputs } = yield* opened(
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

        return {
          burst,
          closed: inputs.find((input) => input._tag === "Closed"),
          drained,
          inputs: tags(inputs).slice(2),
          last,
          unsent: unsentOf(inputs),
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
      inputs: ["Unsent", "Closed"],
      last: ["QUIT"],
      unsent: [["PRIVMSG #iirc :line 8", "PRIVMSG #iirc :line 9", "PRIVMSG #iirc :line 10"]],
    });
  });
});

describe("closing", () => {
  const leaving = scripted(
    script(
      { when: "Opened" },
      { outputs: [sendQuit, hangup], when: "Stopping" },
      { when: "Closed" }
    )
  );

  const stopped = ["Configured", "Opened", "Stopping", "Closed"];

  it("steps a Stopping, sends the Client's QUIT, and hangs up within the bound", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, close, inputs } = yield* opened(world, leaving);

        yield* settle;
        const before = yield* Clock.currentTimeMillis;

        yield* close;

        return {
          elapsed: (yield* Clock.currentTimeMillis) - before,
          heard: yield* heardNow(call),
          inputs: tags(inputs),
        };
      })
    );

    expect(result).toStrictEqual({ elapsed: 0, heard: ["QUIT"], inputs: stopped });
  });

  it("does the same when the fiber that closes it was interrupted, as a signal stops a process", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, closeInterrupted, inputs } = yield* opened(world, leaving);

        yield* settle;
        const before = yield* Clock.currentTimeMillis;

        yield* closeInterrupted;

        return {
          elapsed: (yield* Clock.currentTimeMillis) - before,
          heard: yield* heardNow(call),
          inputs: tags(inputs),
        };
      })
    );

    expect(result).toStrictEqual({ elapsed: 0, heard: ["QUIT"], inputs: stopped });
  });

  it("is bounded even when the Transport's hangup never returns, and stops every timer", async () => {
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

        const { call, close, inputs, network } = yield* opened(
          stuck,
          scripted(
            script(
              { outputs: [wake("keepalive", 60_000)], when: "Opened" },
              { outputs: [sendQuit, hangup], when: "Stopping" }
            )
          ),
          { stopTimeout: 1000 }
        );

        yield* settle;
        const before = yield* Clock.currentTimeMillis;

        // The harness moves the TestClock by the bound once, so a stop that took longer
        // would never finish.
        yield* close;
        yield* TestClock.adjust(120_000);
        yield* settle;

        return {
          elapsed: (yield* Clock.currentTimeMillis) - before - 120_000,
          ended: (yield* Effect.exit(call.say(new TextEncoder().encode("hi"))))._tag,
          inputs: tags(inputs),
          timers: (yield* network.inspect).timers,
        };
      })
    );

    expect(result).toStrictEqual({
      elapsed: 1000,
      ended: "Failure",
      inputs: ["Configured", "Opened", "Stopping"],
      timers: new Map(),
    });
  });
});
