import { Instant } from "@iirc/client";
import { cursorOf, timelineIdOf } from "@iirc/timelines";
import { Option, Schema } from "effect";
import { OpenApi } from "effect/http-api";
import { describe, expect, it } from "vitest";

import { DaemonApi } from "./api.ts";
import {
  Activity,
  IfSequence,
  MemberPage,
  NetworkId,
  NewsEvent,
  TimelineChangesEvent,
  TimelineItem,
} from "./schemas.ts";

const document = OpenApi.fromApi(DaemonApi);

const roundTrip = (each: Activity) =>
  Schema.decodeSync(Activity)(Schema.encodeSync(Activity)(each));

// The one route that needs no key: whether the Daemon is well.
const open = (route: string) => route === "GET /api/health";

describe("the contract", () => {
  it("puts every route under /api, and every one but health behind a key", () => {
    const routes = Object.entries(document.paths).flatMap(([path, operations]) =>
      (["get", "put", "post", "patch", "delete"] as const).flatMap((method) => {
        const operation = operations[method];

        return operation === undefined
          ? []
          : [{ route: `${method.toUpperCase()} ${path}`, security: operation.security }];
      })
    );

    const guarded = routes.filter(({ route }) => !open(route));

    expect(routes.map(({ route }) => route).toSorted()).toStrictEqual([
      "DELETE /api/credentials/{name}",
      "DELETE /api/networks/{network}",
      "DELETE /api/options/{option}",
      "DELETE /api/uploads/{id}",
      "GET /api/credentials",
      "GET /api/health",
      "GET /api/networks",
      "GET /api/networks/{network}/at/{sequence}",
      "GET /api/networks/{network}/configuration",
      "GET /api/networks/{network}/inspect",
      "GET /api/networks/{network}/known",
      "GET /api/networks/{network}/lookups/{intent}",
      "GET /api/networks/{network}/said/{intent}",
      "GET /api/networks/{network}/timelines",
      "GET /api/news",
      "GET /api/options",
      "GET /api/options/changes",
      "GET /api/search",
      "GET /api/tail",
      "GET /api/tail/changes",
      "GET /api/timelines/changes",
      "GET /api/timelines/projection",
      "GET /api/timelines/{timeline}",
      "GET /api/timelines/{timeline}/channel",
      "GET /api/timelines/{timeline}/members",
      "GET /api/uploads",
      "GET /api/uploads/status",
      "GET /api/uploads/storage",
      "GET /api/uploads/{id}",
      "GET /api/uploads/{id}/file",
      "GET /api/uploads/{id}/thumbnail",
      "PATCH /api/uploads/{id}",
      "POST /api/networks/{network}/act",
      "POST /api/networks/{network}/lookups",
      "POST /api/networks/{network}/read",
      "POST /api/networks/{network}/retry",
      "POST /api/networks/{network}/say",
      "POST /api/timelines/{timeline}/read",
      "POST /api/uploads",
      "PUT /api/credentials/{name}",
      "PUT /api/networks/{network}",
      "PUT /api/options/{option}",
    ]);
    expect(new Set(guarded.map(({ security }) => JSON.stringify(security)))).toStrictEqual(
      new Set(['[{"bearer":[]}]'])
    );
    expect(routes.filter(({ route }) => open(route)).map(({ security }) => security)).toStrictEqual(
      [[]]
    );
    expect(document.components.securitySchemes).toStrictEqual({
      bearer: { scheme: "Bearer", type: "http" },
    });
  });

  it("carries a step's sequence as its event id, and a heartbeat with none", () => {
    const wire = [
      {
        data: '{"at":1,"life":1,"network":"libera","news":[],"sequence":7}',
        event: "happened",
        id: "7",
      },
      { data: "{}", event: "heartbeat" },
    ];

    const decoded = wire.map((event) => Schema.decodeUnknownSync(NewsEvent)(event));

    expect(
      decoded.map((event) => (event.event === "happened" ? event.id : undefined))
    ).toStrictEqual([7, undefined]);
    expect(decoded.map((event) => Schema.encodeSync(NewsEvent)(event))).toStrictEqual(wire);
  });

  it("takes the Configuration a PUT was made from as a sequence, or 0 for none, and says 409 when it changed", () => {
    const parse = Schema.decodeUnknownOption(IfSequence);
    const put = document.paths["/api/networks/{network}"]?.put;

    expect({
      parsed: ["0", "12", "-1", "1.5", "x", ""].map((each) => Option.getOrNull(parse(each))),
      statuses: Object.keys(put?.responses ?? {}).toSorted(),
    }).toStrictEqual({
      parsed: [0, 12, null, null, null, null],
      statuses: ["200", "400", "401", "409", "503"],
    });
  });

  it("carries where a folded step leaves a follower as its event id, and a reset or heartbeat with none", () => {
    const data = {
      dropped: [],
      gaps: [],
      items: [],
      merged: [],
      removals: [],
      sequence: 9,
      timelines: [],
    };

    const wire = [
      { data: JSON.stringify(data), event: "changed", id: "1.9" },
      { data: JSON.stringify({ sequence: 10, timelines: null }), event: "overflowed", id: "1.10" },
      { data: JSON.stringify({ through: 10, version: 2 }), event: "reset" },
      { data: "{}", event: "heartbeat" },
    ];

    const decoded = wire.map((event) => Schema.decodeUnknownSync(TimelineChangesEvent)(event));

    expect(decoded.map((event) => ("id" in event ? event.id : undefined))).toStrictEqual([
      { sequence: 9, version: 1 },
      { sequence: 10, version: 1 },
      undefined,
      undefined,
    ]);
    expect(decoded.map((event) => Schema.encodeSync(TimelineChangesEvent)(event))).toStrictEqual(
      wire
    );
  });

  it("marks every message id a Network gave as Untrusted", () => {
    // A fact's value or what it was, when it is a string with no name of its own, is text
    // the document does not mark. Every message id is the named, Untrusted one instead.
    const text = JSON.stringify(document);
    const marked = '{"$ref":"#/components/schemas/UntrustedMessageId"}';

    expect([
      text.includes('"value":{"type":"string"}'),
      text.includes('"was":{"type":"string"}'),
      text.split(`"value":${marked}`).length - 1 >= 5,
      text.split(`"was":${marked}`).length - 1 >= 5,
      text.includes('"UntrustedMessageId":{"type":"string","description":"Untrusted: '),
    ]).toStrictEqual([false, false, true, true, true]);
  });

  it("marks every field of a Lookup's profile a Network wrote as Untrusted", () => {
    const untrusted = '{"$ref":"#/components/schemas/Untrusted"}';
    const nullable = `{"anyOf":[${untrusted},{"type":"null"}]}`;
    const looked = JSON.stringify(document.paths["/api/networks/{network}/lookups/{intent}"]);

    expect(
      [
        `"account":${nullable}`,
        `"away":${nullable}`,
        `"host":${nullable}`,
        `"nick":${untrusted}`,
        `"realname":${nullable}`,
        `"user":${nullable}`,
        `"properties":{"info":${untrusted},"name":${untrusted}}`,
        `"properties":{"name":${untrusted},"prefixes":{"type":"array","items":${untrusted}}}`,
        `"properties":{"numeric":${untrusted},"params":{"type":"array","items":${untrusted}}}`,
        `"reply":${untrusted}},"required":["_tag","notes","reply"]`,
        `"context":{"type":"array","items":${untrusted}}`,
      ].filter((field) => !looked.includes(field))
    ).toStrictEqual([]);
  });

  it("carries a CTCP request with its answer, a reply, and an answer that never left, each field its own, every word Untrusted", () => {
    const request = {
      _tag: "CtcpRequest",
      answer: { _tag: "Answered", text: "1 2" },
      args: "1 2",
      command: "PING",
      nick: "peer",
      target: "iirc",
    } as const;

    const refused = { ...request, answer: { _tag: "Unanswered", reason: "Limited" } } as const;

    const reply = {
      _tag: "CtcpReply",
      args: "irssi",
      command: "VERSION",
      nick: "peer",
      roundTrip: null,
      target: "iirc",
    } as const;

    const pong = { ...reply, args: "1767225600000", command: "PING", roundTrip: 250 } as const;
    const unsent = { _tag: "CtcpUnsent", command: "PING", nick: "peer", target: "iirc" } as const;

    const sent = {
      _tag: "CtcpSent",
      args: "1767225600000",
      command: "PING",
      nick: "peer",
    } as const;

    expect([
      roundTrip(request),
      roundTrip(refused),
      roundTrip(reply),
      roundTrip(pong),
      roundTrip(unsent),
      roundTrip(sent),
      Schema.is(Activity)({ ...refused, answer: { _tag: "Unanswered", reason: "Bored" } }),
      Schema.is(Activity)({ ...pong, roundTrip: -1 }),
      Schema.is(Activity)({ ...pong, roundTrip: 0.5 }),
    ]).toStrictEqual([request, refused, reply, pong, unsent, sent, false, false, false]);
  });

  it("carries what a Message answers, a Direct Message's Channel, and what an item answers, every word Untrusted", () => {
    const untrusted = '{"$ref":"#/components/schemas/Untrusted"}';
    const text = JSON.stringify(document);
    const position = { at: Instant.make(1_762_560_000_000), n: 0, sequence: 3 };
    const cursor = cursorOf(position);

    const encoded: typeof TimelineItem.Encoded = {
      answered: { kind: "Privmsg", position: cursor, sender: "peer", text: "hello" },
      changed: 4,
      content: {
        _tag: "Message",
        answers: "m1",
        at: { _tag: "Unknown" },
        bot: false,
        context: "#iirc",
        id: { _tag: "Unknown" },
        kind: "Privmsg",
        live: true,
        ours: null,
        prefix: null,
        sender: "pal",
        tags: [{ key: "+reply", value: "m1" }],
        target: "iirc",
        text: "hi",
      },
      level: "Highlight",
      network: "libera",
      position: cursor,
      sequence: 4,
      timeline: timelineIdOf(1, 0, 1),
    };

    const decoded = Schema.decodeSync(TimelineItem)(encoded);

    expect([
      decoded.answered?.position,
      Schema.encodeSync(TimelineItem)(decoded),
      Schema.decodeSync(TimelineItem)({ ...encoded, answered: null }).answered,
      text.includes(
        `"sender":${untrusted},"text":${untrusted}},"required":["kind","position","sender","text"]`
      ),
      text.includes('"answers":{"anyOf":[{"$ref":"#/components/schemas/UntrustedMessageId"}'),
      text.includes(`"context":{"anyOf":[${untrusted}`),
    ]).toStrictEqual([position, encoded, null, true, true, true]);
  });

  it("marks every nick, mode, and symbol of a Channel's members as Untrusted, never a key", () => {
    const untrusted = '{"$ref":"#/components/schemas/Untrusted"}';
    const head = JSON.stringify(document.paths["/api/timelines/{timeline}/channel"]);
    const members = JSON.stringify(document.paths["/api/timelines/{timeline}/members"]);

    const page = Schema.encodeSync(MemberPage)({
      members: [
        {
          account: { _tag: "Known", at: Instant.make(0), from: "ircd", value: "bobby" },
          away: { _tag: "Unknown" },
          bot: { _tag: "Unknown" },
          nick: "__proto__",
          prefixes: { _tag: "Partial", at: Instant.make(0), atLeast: ["o"], from: "ircd" },
        },
      ],
      more: false,
      network: NetworkId.make("libera"),
      next: null,
      timeline: timelineIdOf(1, 0, 1),
    });

    expect([
      head.includes(
        `"ranks":{"type":"array","items":{"type":"object","properties":{"mode":${untrusted},"symbol":${untrusted}}`
      ),
      head.includes(`"name":${untrusted}`),
      members.includes(`"nick":${untrusted}`),
      members.includes(`"account":`) &&
        members.includes(`"value":{"anyOf":[${untrusted},{"type":"null"}]}`),
      members.includes(`"atLeast":{"type":"array","items":${untrusted}}`),
      page.members.map((one) => [Object.keys(one).toSorted(), one.nick]),
    ]).toStrictEqual([
      true,
      true,
      true,
      true,
      true,
      [[["account", "away", "bot", "nick", "prefixes"], "__proto__"]],
    ]);
  });
});
