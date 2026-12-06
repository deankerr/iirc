/**
 * A Network through its interface, driving the real Client against an Ircd a test plays
 * on the in-memory Transport.
 */
import { Effect, Exit, Fiber, Result, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { client, IntentId } from "./client/index.ts";
import type { News, NetworkConfiguration } from "./client/index.ts";
import { configured, joined, parse, registered, scripted } from "./client/testing/index.ts";
import { NetworkStopped } from "./driver.ts";
import type { Happened } from "./driver.ts";
import { DecodersMissing } from "./network.ts";
import type { Network } from "./network.ts";
import { runTest, settle, startNetwork } from "./testing/harness.ts";
import type { World } from "./testing/harness.ts";
import type { TestCall } from "./testing/memory-transport.ts";

const text = new TextDecoder();
const encoder = new TextEncoder();

const heardText = (call: TestCall) => call.heard.pipe(Effect.map((bytes) => text.decode(bytes)));

// Plays the Ircd's side of a transcript: says each `<<` Line, and checks each `>>` Line
// is what the Client sent next, byte for byte.
const converse = (call: TestCall, transcript: string) =>
  Effect.gen(function* () {
    for (const item of Result.getOrThrow(parse(transcript))) {
      if (item._tag === "Received") {
        yield* call.say(item.bytes);
      }

      if (item._tag === "Sent") {
        expect(yield* heardText(call)).toBe(`${text.decode(item.bytes)}\r\n`);
      }
    }
  });

const opening = (configuration: NetworkConfiguration, offered: readonly string[]) =>
  registered(configuration, { offered, requested: [] });

// What happened, read from the start up to the first step that holds the News asked for.
const newsUntil = (network: Network, last: (one: News) => boolean) =>
  Stream.runCollect(Stream.takeUntil(network.news, (happened) => happened.news.some(last)));

const describeNews = (happened: readonly Happened[]) =>
  happened.flatMap(({ news }) =>
    news.flatMap((one: News) => {
      switch (one._tag) {
        case "SessionBegan": {
          return [`began ${one.nick}`];
        }

        case "SessionEnded":
        case "ConnectionFailed": {
          return [`${one._tag} ${JSON.stringify(one.reason)}`];
        }

        case "Message": {
          return [
            `${one.sender} ${one.target} :${one.text}${one.ours === undefined ? "" : " (ours)"}`,
          ];
        }

        case "Activity": {
          return [
            one.activity._tag === "Numeric"
              ? `${one.activity._tag} ${one.activity.numeric}`
              : one.activity._tag,
          ];
        }

        case "ChannelLearned":
        case "Confirmed":
        case "Ignored":
        case "LookedUp":
        case "Refolded":
        case "Refused": {
          return [];
        }

        default: {
          return one satisfies never;
        }
      }
    })
  );

const base = configured({ channels: [{ name: "#iirc" }] });

// A Network made from `base`, registered and in its Channel, with its one Connection.
const inChannel = (world: World, options = {}) =>
  Effect.gen(function* () {
    const started = yield* startNetwork(world, client, { configuration: base, ...options });
    const call = yield* world.memory.ircd.accept;

    yield* call.open;
    yield* converse(call, opening(base, []));
    yield* converse(call, joined(base, "#iirc", ["@peer"]));

    return { ...started, call };
  });

describe("a Network made from a Configuration", () => {
  it("upgrades to TLS, registers, joins, talks, keeps alive, and reconnects", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const plain = configured({
          channels: [{ name: "#iirc" }],
          servers: [{ host: "irc.test", port: 6667, tls: false }],
        });

        const { network } = yield* startNetwork(world, client, { configuration: plain });

        // Plaintext first: the Ircd's STS policy names a TLS port, so the Client hangs up
        // and dials it at once.
        const insecure = yield* world.memory.ircd.accept;

        yield* insecure.open;
        yield* converse(insecure, ">> CAP LS 302\n>> NICK iirc\n>> USER iirc 0 * iirc\n");
        yield* insecure.say(encoder.encode(":irc.test CAP * LS :sts=port=6697"));
        const secure = yield* world.memory.ircd.accept;

        yield* secure.open;
        yield* converse(secure, opening(plain, ["sts=duration=3600"]));

        // `CAP END` and the JOIN spent the burst, so the query of the Channel's modes waits
        // its turn.
        const [join = "", rest = ""] = joined(plain, "#iirc", ["@peer"]).split(">> MODE #iirc\n");

        yield* converse(secure, join);
        yield* TestClock.adjust(2000);
        yield* converse(secure, `>> MODE #iirc\n${rest}`);
        yield* settle;
        const registeredAs = (yield* network.known).session;

        const said = yield* network.say({ kind: "Privmsg", target: "#iirc", text: "hello" });

        // The Lines of registration and the join spent the burst, so it waits its turn.
        yield* TestClock.adjust(2000);
        expect(yield* heardText(secure)).toBe("PRIVMSG #iirc hello\r\n");
        yield* secure.say(encoder.encode(":peer!u@h PRIVMSG #iirc :hi there"));
        yield* settle;

        // A minute of silence, and the Client checks the Connection with a PING.
        yield* TestClock.adjust(60_000);
        const ping = yield* heardText(secure);

        // The Connection resets, and the Client redials after its backoff, under the
        // policy it learnt.
        yield* secure.close("Reset");
        yield* settle;
        const waiting = (yield* network.inspect).timers;

        yield* TestClock.adjust(2000);
        const again = yield* world.memory.ircd.accept;

        // Nothing has read what happened until now, and none of it was missed.
        const news = yield* newsUntil(network, (one) => one._tag === "SessionEnded");

        return {
          addresses: [insecure.address, secure.address, again.address],
          news: describeNews(news),
          ping,
          registeredAs,
          said: said._tag,
          waiting: [...waiting.keys()],
        };
      })
    );

    expect(result.addresses).toStrictEqual([
      { host: "irc.test", port: 6667, tls: false },
      { host: "irc.test", port: 6697, tls: true },
      { host: "irc.test", port: 6697, tls: true },
    ]);
    expect([result.registeredAs._tag, result.said]).toStrictEqual(["Registered", "Said"]);
    expect(result.ping).toMatch(/^PING \S+\r\n$/u);
    expect(result.waiting).toContain("redial");
    expect(result.news).toStrictEqual([
      'ConnectionFailed {"_tag":"Upgrading","port":6697}',
      "began iirc",
      "Numeric 001",
      "Numeric 002",
      "Numeric 003",
      "Numeric 004",
      "Joined",
      "iirc #iirc :hello (ours)",
      "peer #iirc :hi there",
      'SessionEnded {"_tag":"Closed","reason":"Reset"}',
    ]);
  });

  it("starts from its Configuration alone, whatever a Network before it learnt", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const plain = configured({ servers: [{ host: "irc.test", port: 6667, tls: false }] });
        const first = yield* startNetwork(world, client, { configuration: plain });
        const insecure = yield* world.memory.ircd.accept;

        yield* insecure.open;
        yield* insecure.say(encoder.encode(":irc.test CAP * LS :sts=port=6697"));
        const upgraded = yield* world.memory.ircd.accept;

        yield* first.close;

        yield* startNetwork(world, client, { configuration: plain });
        const afresh = yield* world.memory.ircd.accept;

        return [upgraded.address.port, afresh.address.port];
      })
    );

    expect(result).toStrictEqual([6697, 6667]);
  });
});

describe("telling a Network", () => {
  it("a new Configuration joins the Channel it adds", async () => {
    const heard = await runTest((world) =>
      Effect.gen(function* () {
        const { call, network } = yield* inChannel(world);

        yield* network.configure(configured({ channels: [{ name: "#iirc" }, { name: "#more" }] }));
        // Registration, the join, and the query of its modes spent the burst.
        yield* TestClock.adjust(2000);

        return yield* heardText(call);
      })
    );

    expect(heard).toBe("JOIN #more\r\n");
  });

  it("to say something answers Refused while there is no Session, and sends nothing", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { network } = yield* startNetwork(world, client, { configuration: base });

        return yield* network.say({ kind: "Privmsg", target: "#iirc", text: "too soon" });
      })
    );

    expect(result).toMatchObject({ _tag: "Refused", reason: { _tag: "Offline" } });
  });

  it("what never left is told as Unsent when the Ircd ends the Connection first", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, network } = yield* inChannel(world);
        const intents: IntentId[] = [];

        for (const words of ["one", "two", "three"]) {
          const said = yield* network.say({ kind: "Privmsg", target: "#iirc", text: words });

          intents.push(said.intent);
        }

        // Registration, the join, and the query of its modes spent the burst, so the first
        // leaves after one interval, and the others wait on.
        yield* TestClock.adjust(2000);
        const heard = yield* heardText(call);

        yield* call.close("Reset");

        const news = yield* newsUntil(network, (one) => one._tag === "SessionEnded");

        return {
          heard,
          refused: news.flatMap((happened) =>
            happened.news.flatMap((one) =>
              one._tag === "Refused" ? [[intents.indexOf(one.intent), one.reason._tag]] : []
            )
          ),
        };
      })
    );

    expect(result).toStrictEqual({
      heard: "PRIVMSG #iirc one\r\n",
      refused: [
        [1, "Unsent"],
        [2, "Unsent"],
      ],
    });
  });

  it("to act answers Acted, and the Ircd's error comes as News under the same intent", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, network } = yield* inChannel(world);

        const acted = yield* network.act({
          action: { _tag: "Topic", channel: "#iirc", text: "a topic" },
        });

        const unsendable = yield* network.act({
          action: { _tag: "Kick", channel: "nobody", nicks: ["peer"], reason: null },
        });

        // Registration, the join, and the query of its modes spent the burst.
        yield* TestClock.adjust(2000);
        const heard = yield* heardText(call);

        yield* call.say(encoder.encode(":irc.test 482 iirc #iirc :You're not channel operator"));

        const news = yield* newsUntil(
          network,
          (one) => one._tag === "Refused" && one.intent === acted.intent
        );

        return {
          acted: acted._tag,
          heard,
          refused: news.flatMap((happened) =>
            happened.news.flatMap((one) =>
              one._tag === "Refused" && one.intent === acted.intent ? [one.reason] : []
            )
          ),
          unsendable,
        };
      })
    );

    expect(result).toMatchObject({
      acted: "Acted",
      heard: "TOPIC #iirc :a topic\r\n",
      refused: [{ _tag: "Rejected", reply: "482" }],
      unsendable: { _tag: "Refused", reason: { _tag: "Unsendable" } },
    });
  });
});

describe("asking a Network", () => {
  it("waits for the result of a Lookup, and answers one made with no Session as refused", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { network } = yield* startNetwork(world, client, { configuration: base });
        const refused = yield* network.look({ lookup: { _tag: "Whois", nick: "peer" } });
        const call = yield* world.memory.ircd.accept;

        yield* call.open;
        yield* converse(call, opening(base, []));
        yield* converse(call, joined(base, "#iirc", ["@peer"]));

        const looking = yield* Effect.forkChild(
          network.look({ intent: IntentId.make("who"), lookup: { _tag: "Whois", nick: "peer" } })
        );

        // Registration, the join, and the query of its modes spent the burst.
        yield* TestClock.adjust(2000);
        const heard = yield* heardText(call);

        yield* call.say(encoder.encode(":irc.test 311 iirc peer ~u peer.test * :Peer"));
        yield* call.say(encoder.encode(":irc.test 318 iirc peer :End of WHOIS"));

        return { heard, looked: yield* Fiber.join(looking), refused };
      })
    );

    expect(result).toMatchObject({
      heard: "WHOIS peer\r\n",
      looked: {
        _tag: "LookedUp",
        intent: "who",
        result: { _tag: "Found", profiles: [{ host: "peer.test", nick: "peer", user: "~u" }] },
      },
      refused: { _tag: "LookedUp", result: { _tag: "Refused", reason: "Offline" } },
    });
  });

  it("answers Pending past its bound, and the result comes as News under its intent", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, network } = yield* inChannel(world, { lookTimeout: "5 seconds" });

        const looking = yield* Effect.forkChild(
          network.look({ lookup: { _tag: "Whowas", nick: "gone" } })
        );

        // Registration, the join, and the query of its modes spent the burst.
        yield* TestClock.adjust(2000);
        yield* heardText(call);
        yield* call.say(encoder.encode(":irc.test 314 iirc gone ~g gone.test * :Gone"));
        yield* settle;
        yield* TestClock.adjust("5 seconds");

        const pending = yield* Fiber.join(looking);

        yield* call.say(encoder.encode(":irc.test 369 iirc gone :End of WHOWAS"));

        const news = yield* newsUntil(network, (one) => one._tag === "LookedUp");

        return {
          later: news.flatMap((happened) =>
            happened.news.flatMap((one) =>
              one._tag === "LookedUp" ? [[one.intent === pending.intent, one.result._tag]] : []
            )
          ),
          pending: pending._tag,
        };
      })
    );

    expect(result).toStrictEqual({ later: [[true, "Found"]], pending: "Pending" });
  });
});

describe("closing a Network's Scope", () => {
  it("says QUIT, ends what happened, and fails what it is told after", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        const { call, close, network } = yield* inChannel(world);

        yield* close;

        // The stream ends, so collecting all of it ends too.
        const news = yield* Stream.runCollect(network.news);
        const heard: string[] = [];

        for (let next = yield* Effect.exit(Effect.timeoutOption(heardText(call), 0)); ;) {
          if (next._tag !== "Success" || next.value._tag === "None") {
            break;
          }

          heard.push(next.value.value);
          next = yield* Effect.exit(Effect.timeoutOption(heardText(call), 0));
        }

        return {
          ended: describeNews(news).at(-1),
          heard: heard.at(-1),
          status: (yield* network.inspect).status,
          told: yield* Effect.exit(network.retry),
        };
      })
    );

    expect(result.heard).toMatch(/^QUIT/u);
    expect(result.ended).toMatch(/^SessionEnded/u);
    expect(result.status).toStrictEqual({ _tag: "Stopped", reason: "The network closed" });
    expect(result.told).toStrictEqual(
      Exit.fail(new NetworkStopped({ reason: "The network closed" }))
    );
  });
});

describe("a Network that cannot run", () => {
  it("is not made when this runtime is missing a decoder", async () => {
    const exit = await runTest((world) =>
      Effect.exit(startNetwork(world, scripted([]), { configuration: base }, () => ["big5"]))
    );

    expect(exit).toStrictEqual(Exit.fail(new DecodersMissing({ missing: ["big5"] })));
  });

  it("stops on a defect of its Client, says why, and ends what happened", async () => {
    const result = await runTest((world) =>
      Effect.gen(function* () {
        // Throws for a Line saying `BOOM`, as a Client with a bug might.
        const fragile: typeof client = {
          ...client,
          step: (state, input) => {
            if (input._tag === "Received" && text.decode(input.bytes) === "BOOM") {
              throw new Error("boom");
            }

            return client.step(state, input);
          },
        };

        const { network } = yield* startNetwork(world, fragile, { configuration: base });
        const call = yield* world.memory.ircd.accept;

        yield* call.open;
        yield* call.say(encoder.encode("BOOM"));
        yield* Stream.runDrain(network.news);

        return {
          errors: world.logged.filter((one) => one.level === "Error").length,
          status: (yield* network.inspect).status,
          told: yield* Effect.exit(network.retry),
        };
      })
    );

    const reason = "Client error: Error: boom";

    expect(result).toStrictEqual({
      errors: 1,
      status: { _tag: "Stopped", reason },
      told: Exit.fail(new NetworkStopped({ reason })),
    });
  });
});
