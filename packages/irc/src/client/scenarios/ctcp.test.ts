/**
 * CTCP requests and replies. Every request is Activity, and so is every reply, and Self
 * answers none.
 */
import { describe, expect, it } from "vitest";

import { client, makeClient } from "../core.ts";
import type { Feature } from "../feature.ts";
import { FeatureName } from "../ids.ts";
import type { News } from "../news.ts";
import { register, registry } from "../registry.ts";
import type { State } from "../state.ts";
import { configured, floorIsupport, joined, play, registered } from "../testing/index.ts";
import type { Played } from "../testing/index.ts";

const base = configured();

const lines = (...rows: readonly string[]): string => rows.map((row) => `${row}\n`).join("");

const inChannel = [registered(base), joined(base, "#iirc", ["peer"])];

const played = (transcript: readonly string[]) => play(client, { configuration: base, transcript });

// The Target of each NOTICE sent.
const notices = (run: Played<State>): readonly unknown[] =>
  run.steps.flatMap((step) =>
    step.outputs.flatMap((output) =>
      output._tag === "Send" && output.line.command === "NOTICE" ? [output.line.params[0]] : []
    )
  );

// Every Refused News of the run.
const refusals = (run: Played<State>): readonly News[] =>
  run.steps.flatMap((step) => step.news.filter((news) => news._tag === "Refused"));

describe("a CTCP request", () => {
  it("is Activity where it was sent, and Self answers none", () => {
    const run = played([
      ...inChannel,
      lines(
        "<<\\ :peer!u@h PRIVMSG iirc :\\x01VERSION\\x01",
        "?? activity CtcpRequest peer iirc VERSION in=existing-direct:peer in=network",
        "<<\\ :peer!u@h PRIVMSG iirc :\\x01PING 1767225600 123\\x01",
        "?? activity CtcpRequest peer iirc PING in=existing-direct:peer in=network :1767225600 123",
        "<<\\ :peer!u@h PRIVMSG #iirc :\\x01USERINFO who are you\\x01",
        "?? activity CtcpRequest peer #iirc USERINFO in=channel:#iirc :who are you"
      ),
    ]);

    expect(notices(run)).toStrictEqual([]);
  });

  it("is dropped when it is a DCC, and not reported", () => {
    const run = played([
      ...inChannel,
      lines("<<\\ :peer!u@h PRIVMSG iirc :\\x01DCC SEND file 2130706433 5000 10\\x01"),
    ]);

    expect(run.steps.at(-1)).toMatchObject({ news: [], outputs: [] });
  });
});

describe("a CTCP reply", () => {
  it("is Activity that names who replied, and with what, and answers nothing", () => {
    played([
      ...inChannel,
      lines(
        "<<\\ :peer!u@h NOTICE iirc :\\x01VERSION irssi 1.4\\x01",
        "?? activity CtcpReply peer iirc VERSION in=existing-direct:peer in=network :irssi 1.4",
        "<<\\ :peer!u@h NOTICE iirc :\\x01PING 123",
        "?? activity CtcpReply peer iirc PING in=existing-direct:peer in=network :123"
      ),
    ]);

    expect.assertions(0);
  });
});

// The token Self's `PING`s carry: the instant the first was sent, in milliseconds, and how
// many the Connection has had before it.
const sentAt = "1767225600000";
const first = `${sentAt}-0`;
const second = `${sentAt}-1`;

// What the Ircd says to a request, from `peer`, back to Self.
const pong = (token: string, from = "peer") =>
  `<<\\ :${from}!u@h NOTICE iirc :\\x01PING ${token}\\x01`;

describe("a CTCP request the Owner sends", () => {
  it("goes to the User verbatim, upper-cased, and is reported where their replies go", () => {
    played([
      ...inChannel,
      lines(
        "!! ctcp peer version",
        ">>\\ PRIVMSG peer \\x01VERSION\\x01",
        "?? activity CtcpSent peer VERSION in=existing-direct:peer in=network",
        "!! ctcp peer FINGER :are you there",
        ">>\\ PRIVMSG peer :\\x01FINGER are you there\\x01",
        "?? activity CtcpSent peer FINGER in=existing-direct:peer in=network :are you there",
        "<<\\ :peer!u@h NOTICE iirc :\\x01VERSION irssi 1.4\\x01",
        "?? activity CtcpReply peer iirc VERSION in=existing-direct:peer in=network :irssi 1.4"
      ),
    ]);

    expect.assertions(0);
  });

  it("is refused for a Channel, a STATUSMSG Target, or a mask, and nothing is sent", () => {
    played([
      registered(base, { isupport: [...floorIsupport, "STATUSMSG=@+"] }),
      lines(
        "!! ctcp #iirc VERSION",
        "?? refused i1 Unsendable ctcp=#iirc:VERSION in=network",
        "!! ping #iirc",
        "?? refused i2 Unsendable ping=#iirc in=network",
        "!! ctcp @#iirc VERSION",
        '?? refused i3 Unsendable ctcp="@#iirc":VERSION in=network',
        "!! ping $*.test",
        "?? refused i4 Unsendable ping=$*.test in=network",
        "!! ctcp peer,other VERSION",
        "?? refused i5 Unsendable ctcp=peer,other:VERSION in=network"
      ),
    ]);

    expect.assertions(0);
  });

  it("is refused as ACTION, which is a Message, or DCC, which is never sent", () => {
    played([
      registered(base),
      lines(
        "!! ctcp peer action :waves",
        "?? refused i1 Unsendable ctcp=peer:ACTION in=network",
        "!! ctcp peer Dcc :SEND file 2130706433 5000 10",
        "?? refused i2 Unsendable ctcp=peer:DCC in=network"
      ),
    ]);

    expect.assertions(0);
  });

  it("is Rejected by a labelled 401, which its label ties to it", () => {
    played([
      registered(base, { offered: ["batch", "echo-message", "labeled-response"] }),
      lines(
        "!! ctcp nobody VERSION",
        ">>\\ @label=l1 PRIVMSG nobody \\x01VERSION\\x01",
        "<< @label=l1 :irc.test 401 iirc nobody :No such nick/channel",
        "?? refused i1 Rejected 401 ctcp=nobody:VERSION in=network"
      ),
    ]);

    expect.assertions(0);
  });

  it("is not refused, nor is a PING, by a 401 with no label, which nothing ties to it", () => {
    const run = played([
      ...inChannel,
      lines(
        "!! ctcp peer VERSION",
        ">>\\ PRIVMSG peer \\x01VERSION\\x01",
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        "...",
        "<< :irc.test 401 iirc peer :No such nick/channel"
      ),
    ]);

    expect(refusals(run)).toStrictEqual([]);
  });

  it("with echo-message, is reported once, and its echo adds nothing", () => {
    const run = played([
      registered(base, { offered: ["batch", "echo-message", "labeled-response"] }),
      joined(base, "#iirc", ["peer"]),
      lines(
        "!! ping peer",
        `>>\\ @label=l1 PRIVMSG peer :\\x01PING ${first}\\x01`,
        `?? activity CtcpSent peer PING in=existing-direct:peer in=network :${first}`,
        `<<\\ @label=l1 :iirc!u@h PRIVMSG peer :\\x01PING ${first}\\x01`,
        "+1s",
        pong(first),
        `?? activity CtcpReply peer iirc PING round-trip=1000ms in=existing-direct:peer in=network :${first}`
      ),
    ]);

    expect(run.steps.at(-2)).toMatchObject({ news: [], outputs: [] });
  });
});

describe("a PING the Owner sends", () => {
  it("carries the instant it was sent, and its reply the round trip, by when each was journaled", () => {
    played([
      ...inChannel,
      lines(
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        `?? activity CtcpSent peer PING in=existing-direct:peer in=network :${first}`,
        "+250ms",
        pong(first, "PEER"),
        `?? activity CtcpReply PEER iirc PING round-trip=250ms in=existing-direct:peer:PEER in=network :${first}`
      ),
    ]);

    expect.assertions(0);
  });

  it("measures a PING sent as a CTCP with the Owner's own token too", () => {
    played([
      ...inChannel,
      lines(
        "!! ctcp peer ping :mine",
        ">>\\ PRIVMSG peer :\\x01PING mine\\x01",
        "+2s",
        pong("mine"),
        "?? activity CtcpReply peer iirc PING round-trip=2000ms in=existing-direct:peer in=network :mine"
      ),
    ]);

    expect.assertions(0);
  });

  it("tells apart PINGs sent in the same instant", () => {
    played([
      ...inChannel,
      lines(
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${second}\\x01`,
        "+1s",
        pong(second),
        `?? activity CtcpReply peer iirc PING round-trip=1000ms in=existing-direct:peer in=network :${second}`,
        "+1s",
        pong(first),
        `?? activity CtcpReply peer iirc PING round-trip=2000ms in=existing-direct:peer in=network :${first}`
      ),
    ]);

    expect.assertions(0);
  });

  it("never gives one PING's token to another, even once the first has been answered", () => {
    played([
      ...inChannel,
      lines(
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        pong(first),
        `?? activity CtcpReply peer iirc PING round-trip=0ms in=existing-direct:peer in=network :${first}`,
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${second}\\x01`,
        "+1s",
        // A duplicate of the first reply is no reply to the second.
        pong(first),
        `?? activity CtcpReply peer iirc PING in=existing-direct:peer in=network :${first}`,
        pong(second),
        `?? activity CtcpReply peer iirc PING round-trip=1000ms in=existing-direct:peer in=network :${second}`
      ),
    ]);

    expect.assertions(0);
  });

  it("is measured by a reply from the User who asked after they changed nick", () => {
    played([
      ...inChannel,
      lines(
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        "<< :peer!u@h NICK other",
        "+1s",
        pong(first, "other"),
        `?? activity CtcpReply other iirc PING round-trip=1000ms in=existing-direct:other in=network :${first}`
      ),
    ]);

    expect.assertions(0);
  });

  it("is not measured by another User who took the nick it was sent to", () => {
    played([
      registered(base),
      joined(base, "#iirc", ["peer", "bob"]),
      lines(
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        "<< :peer!u@h NICK other",
        "<< :bob!u@h NICK peer",
        "+1s",
        pong(first),
        `?? activity CtcpReply peer iirc PING in=existing-direct:peer in=network :${first}`,
        pong(first, "other"),
        `?? activity CtcpReply other iirc PING round-trip=1000ms in=existing-direct:other in=network :${first}`
      ),
    ]);

    expect.assertions(0);
  });

  it("is not measured by another User who took the nick once the User it went to quit", () => {
    played([
      registered(base),
      joined(base, "#iirc", ["peer"]),
      lines(
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        "<< :peer!u@h QUIT :gone",
        "<< :peer!u2@h2 JOIN #iirc",
        "+1s",
        pong(first),
        `?? activity CtcpReply peer iirc PING in=existing-direct:peer in=network :${first}`
      ),
    ]);

    expect.assertions(0);
  });

  it("is not measured by a reply to a Channel, which leaves it for the direct reply", () => {
    played([
      ...inChannel,
      lines(
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        "+1s",
        `<<\\ :peer!u@h NOTICE #iirc :\\x01PING ${first}\\x01`,
        `?? activity CtcpReply peer #iirc PING in=channel:#iirc :${first}`,
        "+1s",
        pong(first),
        `?? activity CtcpReply peer iirc PING round-trip=2000ms in=existing-direct:peer in=network :${first}`
      ),
    ]);

    expect.assertions(0);
  });

  it("gives no round trip to a reply with another token, from another User, or unasked for", () => {
    played([
      ...inChannel,
      lines(
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        "+1s",
        pong("1767225600001"),
        "?? activity CtcpReply peer iirc PING in=existing-direct:peer in=network :1767225600001",
        pong(first, "other"),
        `?? activity CtcpReply other iirc PING in=existing-direct:other in=network :${first}`,
        `<<\\ :irc.test NOTICE iirc :\\x01PING ${first}\\x01`,
        `?? activity CtcpReply irc.test iirc PING in=network :${first}`,
        `<<\\ :peer!u@h NOTICE iirc :\\x01VERSION ${first}\\x01`,
        `?? activity CtcpReply peer iirc VERSION in=existing-direct:peer in=network :${first}`,
        pong(first),
        `?? activity CtcpReply peer iirc PING round-trip=1000ms in=existing-direct:peer in=network :${first}`,
        // Its round trip is told once.
        pong(first),
        `?? activity CtcpReply peer iirc PING in=existing-direct:peer in=network :${first}`
      ),
    ]);

    expect.assertions(0);
  });

  it("gives no round trip to a reply read from history", () => {
    const history: Feature = {
      label: (arrival) => ({
        value: arrival.batch === undefined ? arrival : { ...arrival, live: false },
      }),
      name: FeatureName.make("history"),
      needs: {},
      own: undefined,
    };

    play(makeClient([...registry, register(history)]), {
      configuration: base,
      transcript: [
        registered(base, { offered: ["batch"] }),
        joined(base, "#iirc", ["peer"]),
        lines(
          "!! ping peer",
          `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
          "<< :irc.test BATCH +h chathistory iirc",
          `<<\\ @batch=h :peer!u@h NOTICE iirc :\\x01PING ${first}\\x01`,
          `?? activity CtcpReply peer iirc PING history in=existing-direct:peer in=network :${first}`,
          "<< :irc.test BATCH -h"
        ),
      ],
    });

    expect.assertions(0);
  });

  it("forgets every PING when the Session ends, so a reply in the next gives no round trip", () => {
    played([
      ...inChannel,
      lines(
        "!! ping peer",
        `>>\\ PRIVMSG peer :\\x01PING ${first}\\x01`,
        "== closed Reset",
        "...",
        "+2s",
        "-> dial irc.test:6697 tls",
        "== opened",
        "...",
        "<< :irc.test 001 iirc :Welcome",
        "...",
        pong(first),
        `?? activity CtcpReply peer iirc PING in=existing-direct:peer in=network :${first}`
      ),
    ]);

    expect.assertions(0);
  });
});
