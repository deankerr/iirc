/**
 * A SASL `SCRAM-SHA-256` login through a Network, driving the real Client against an Ircd
 * that answers with RFC 7677's test vector: what goes on the wire, and that nothing made
 * from the password is logged.
 */
import { Effect, Random } from "effect";
import { Base64 } from "effect/encoding";
import { describe, expect, it } from "vitest";

import { client } from "./client/index.ts";
import { configured } from "./client/testing/index.ts";
import { CredentialName } from "./protocol/line.ts";
import { runTest, settle, startNetwork } from "./testing/harness.ts";
import type { World } from "./testing/harness.ts";

const credential = CredentialName.make("libera-password");
const text = new TextDecoder();
const b64 = (message: string) => Base64.encode(new TextEncoder().encode(message));

// RFC 7677's test vector, section 3.
const nonce = "rOprNGfwEbeRWgbNEkqO";
const clientFirst = b64(`n,,n=user,r=${nonce}`);

const serverFirst = b64(
  "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096"
);

const proof = "dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=";

const clientFinal = b64(`c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=${proof}`);

const serverFinal = b64("v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=");
const wrongFinal = b64("v=7rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=");

// A Random that gives the bytes of RFC 7677's nonce, in order, to `nextIntBetween(0, 255)`.
const fixedRandom = (): Random.Random => {
  const decoded = Base64.decode(nonce);
  const bytes = decoded._tag === "Success" ? decoded.success : new Uint8Array();
  let next = 0;

  return {
    nextDoubleUnsafe: () => {
      const byte = bytes[next] ?? 0;

      next += 1;

      return (byte + 0.5) / 256;
    },
    nextIntUnsafe: () => 0,
  };
};

const configuration = configured({
  login: { _tag: "Sasl", account: "user", mechanism: "auto", password: credential, required: true },
  nicks: ["user"],
});

// Logs in against an Ircd that sends `final` as its server-final message, and gives what
// the Ircd heard and what was logged.
const login = (world: World, final: string) =>
  Effect.gen(function* () {
    world.held.set(credential, "pencil");

    // The Network is made with the fixed Random, and its nonce is made from it whoever
    // tells it things after.
    yield* startNetwork(world, client, {
      configuration,
      pacing: { burst: 100, interval: 1 },
    }).pipe(Effect.provideService(Random.Random, fixedRandom()));

    const call = yield* world.memory.ircd.accept;
    const heard: string[] = [];

    const hear = Effect.gen(function* () {
      const bytes = yield* call.heard;

      heard.push(text.decode(bytes).trimEnd());
    });

    const say = (line: string) => call.say(new TextEncoder().encode(`${line}\r\n`));

    yield* call.open;
    yield* Effect.repeat(hear, { times: 2 });
    yield* say(":irc.test CAP * LS :sasl=PLAIN,SCRAM-SHA-256");
    yield* hear;
    yield* say(":irc.test CAP user ACK :sasl");
    yield* hear;
    yield* say("AUTHENTICATE +");
    yield* hear;
    yield* say(`AUTHENTICATE ${serverFirst}`);
    yield* hear;
    yield* say(`AUTHENTICATE ${final}`);
    yield* say(":irc.test 900 user user!user@host user :You are now logged in as user");
    yield* say(":irc.test 903 user :SASL authentication successful");
    yield* hear;
    yield* hear;
    yield* settle;

    return { heard, logged: JSON.stringify(world.logged) };
  });

describe("a SCRAM-SHA-256 login", () => {
  it("answers each round from the exchange, sends `+` once verified, and logs no secret", async () => {
    const result = await runTest((world) => login(world, serverFinal));

    expect(result.heard).toStrictEqual([
      "CAP LS 302",
      "NICK user",
      "USER iirc 0 * iirc",
      "CAP REQ sasl",
      "AUTHENTICATE SCRAM-SHA-256",
      `AUTHENTICATE ${clientFirst}`,
      `AUTHENTICATE ${clientFinal}`,
      "AUTHENTICATE +",
      "CAP END",
    ]);

    const made = [clientFirst, clientFinal, proof, "pencil"];

    expect(made.filter((secret) => result.logged.includes(secret))).toStrictEqual([]);
  });

  it("aborts with `AUTHENTICATE *` when the server signature differs, and gives up", async () => {
    const result = await runTest((world) => login(world, wrongFinal));

    expect(result.heard.slice(7)).toStrictEqual(["AUTHENTICATE *", "QUIT"]);
  });
});
