/**
 * A Network over real sockets: the real Client, the Bun Transport, and an Ircd a test
 * plays on loopback over TLS, on the real clock.
 */
import { Effect, Exit, Option, Result, Scope, Stream } from "effect";
import { describe, expect, it } from "vitest";

import { configured, parse, registered } from "../client/testing/index.ts";
import { makeNetwork } from "../network.ts";
import { Transport } from "../transport.ts";
import { makeCertificate, makeLoopbackHarness } from "./testing/loopback.ts";

const certificate = makeCertificate("irc.test");
const text = new TextDecoder();

describe("a Network over the Bun Transport", () => {
  it("registers over TLS, tells a Message as News, and says QUIT as its Scope closes", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { ircd, transport } = yield* makeLoopbackHarness({ certificate });
          const configuration = configured();
          const own = yield* Scope.make();

          const network = yield* makeNetwork({
            configuration,
            // Nothing here waits its turn, so the test waits on nothing but the sockets.
            pacing: { burst: 100, interval: 1 },
            reveal: () => Effect.succeedNone,
          }).pipe(Scope.provide(own), Effect.provideService(Transport, transport));

          const call = yield* ircd.accept;
          const heard: string[] = [];

          yield* call.open;

          for (const item of Result.getOrThrow(
            parse(registered(configuration, { offered: [], requested: [] }))
          )) {
            if (item._tag === "Received") {
              yield* call.say(item.bytes);
            }

            if (item._tag === "Sent") {
              heard.push(text.decode(yield* call.heard).trimEnd());
            }
          }

          yield* call.say(new TextEncoder().encode(":peer!u@h PRIVMSG iirc :hello over tls"));

          const said = yield* network.news.pipe(
            Stream.flatMap(({ news }) => Stream.fromIterable(news)),
            Stream.filter((one) => one._tag === "Message"),
            Stream.runHead
          );

          const session = (yield* network.known).session._tag;

          yield* Scope.close(own, Exit.void);

          return {
            heard,
            last: text.decode(yield* call.heard).trimEnd(),
            said: said.pipe(Option.map((one) => (one._tag === "Message" ? one.text : ""))),
            session,
            tls: call.address.tls,
          };
        })
      )
    );

    expect(result.heard.slice(0, 3)).toStrictEqual([
      "CAP LS 302",
      "NICK iirc",
      "USER iirc 0 * iirc",
    ]);
    expect(result).toMatchObject({
      said: Option.some("hello over tls"),
      session: "Registered",
      tls: true,
    });
    expect(result.last).toMatch(/^QUIT/u);
  });
});
