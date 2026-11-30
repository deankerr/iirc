import { Instant } from "@iirc/client";
import { cursorOf, timelineIdOf } from "@iirc/timelines";
import { Option, Schema } from "effect";
import { OpenApi } from "effect/http-api";
import { describe, expect, it } from "vitest";

import { DaemonApi, requestParseOptions } from "./api.ts";
import {
  Activity,
  IfSequence,
  MemberPage,
  NetworkId,
  NewsEvent,
  TimelineChangesEvent,
  TimelineItem,
  UiEvent,
  UiValue,
} from "./schemas.ts";
import {
  AliasLine,
  AliasName,
  Aliases,
  FontShown,
  UiInForce,
  UiOptionName,
  UiOptions,
  isFontName,
  uiDefaults,
  uiOptionNames,
  uiNameKept,
  uiValueKept,
} from "./ui.ts";

const document = OpenApi.fromApi(DaemonApi);

/**
 * Aliases of one line, each named for its place.
 * @param count - How many.
 * @returns The aliases.
 */
const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ line: "/join $1", name: `a${index}` }));

/**
 * A font decoded from JSON, or null when refused.
 * @param each - The JSON.
 * @returns The font.
 */
const font = (each: Schema.Json) => Option.getOrNull(Schema.decodeUnknownOption(FontShown)(each));

const roundTrip = (each: Activity) =>
  Schema.decodeSync(Activity)(Schema.encodeSync(Activity)(each));

// The routes that need no key or sign-in: signing in and out, and whether the Daemon is well.
const open = (route: string) => route.endsWith(" /api/sign-in") || route === "GET /api/health";

describe("the contract", () => {
  it("puts every route under /api, and every one but signing in and out, and health, behind a key or a sign-in", () => {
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
      "DELETE /api/sign-in",
      "DELETE /api/ui/{option}",
      "DELETE /api/uploads/{id}",
      "GET /api/credentials",
      "GET /api/health",
      "GET /api/links/read",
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
      "GET /api/previews/changes",
      "GET /api/previews/images/{hash}",
      "GET /api/previews/{id}/stream",
      "GET /api/search",
      "GET /api/tail",
      "GET /api/tail/changes",
      "GET /api/timelines/changes",
      "GET /api/timelines/projection",
      "GET /api/timelines/{timeline}",
      "GET /api/timelines/{timeline}/channel",
      "GET /api/timelines/{timeline}/export",
      "GET /api/timelines/{timeline}/members",
      "GET /api/ui",
      "GET /api/ui/changes",
      "GET /api/uploads",
      "GET /api/uploads/changes",
      "GET /api/uploads/status",
      "GET /api/uploads/{id}",
      "GET /api/uploads/{id}/content",
      "PATCH /api/uploads/{id}",
      "POST /api/networks/{network}/act",
      "POST /api/networks/{network}/close",
      "POST /api/networks/{network}/lookups",
      "POST /api/networks/{network}/read",
      "POST /api/networks/{network}/retry",
      "POST /api/networks/{network}/say",
      "POST /api/sign-in",
      "POST /api/timelines/{timeline}/close",
      "POST /api/timelines/{timeline}/previews",
      "POST /api/timelines/{timeline}/previews/held",
      "POST /api/timelines/{timeline}/previews/press",
      "POST /api/timelines/{timeline}/read",
      "POST /api/uploads",
      "PUT /api/credentials/{name}",
      "PUT /api/networks/{network}",
      "PUT /api/options/{option}",
      "PUT /api/ui/{option}",
    ]);
    expect(new Set(guarded.map(({ security }) => JSON.stringify(security)))).toStrictEqual(
      new Set(['[{"bearer":[]},{"signIn":[]}]'])
    );
    expect(routes.filter(({ route }) => open(route)).map(({ security }) => security)).toStrictEqual(
      [[], [], []]
    );
    expect(document.components.securitySchemes).toStrictEqual({
      bearer: { scheme: "Bearer", type: "http" },
      signIn: { in: "cookie", name: "iirc_sign_in", type: "apiKey" },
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
      statuses: ["200", "400", "401", "403", "409", "503"],
    });
  });

  it("says what each ui option is and starts as, and takes only an option it has", () => {
    // A theme imported, its palette all one grey.
    const mine = {
      name: "mine",
      palette: {
        ansi: Array.from({ length: 16 }, () => "#808080"),
        background: "#000000",
        foreground: "#ffffff",
      },
    };

    const option = Schema.decodeUnknownOption(UiOptionName);
    const options = Schema.decodeUnknownOption(UiOptions);
    const set = document.paths["/api/ui/{option}"]?.put;

    expect({
      defaults: uiDefaults,
      names: uiOptionNames,
      option: [
        "conversation.timeFormat",
        "theme",
        "conversation.activity",
        "nope",
        "TIME",
        "time",
      ].map((each) => Option.getOrNull(option(each))),
      options: [
        {
          ...uiDefaults,
          "conversation.activity": "quiet",
          "conversation.timeFormat": "HH:mm:ss",
          theme: "dark",
        },
        { ...uiDefaults, "conversation.activity": "loud", theme: "dark" },
        { "conversation.timeFormat": "HH:mm", theme: "dark" },
        { ...uiDefaults, theme: "tokyo-night" },
        { ...uiDefaults, theme: "Tokyo Night" },
        { ...uiDefaults, "conversation.colors": "raw", "theme.imported": [mine] },
        { ...uiDefaults, "theme.imported": [mine, mine] },
        {
          ...uiDefaults,
          "theme.imported": [{ ...mine, palette: { ...mine.palette, ansi: ["#000000"] } }],
        },
        {
          ...uiDefaults,
          "theme.imported": [{ ...mine, palette: { ...mine.palette, background: "#FFF" } }],
        },
        { ...uiDefaults, font: "jetbrains-mono", "font.size": 10 },
        { ...uiDefaults, font: "atkinson-hyperlegible-mono", "font.size": 24 },
        { ...uiDefaults, font: "system-sans" },
        { ...uiDefaults, font: "inter", "font.size": 16 },
        { ...uiDefaults, "font.size": 9 },
        { ...uiDefaults, "font.size": 25 },
        { ...uiDefaults, "font.size": 14.5 },
        { ...uiDefaults, "font.size": "14" },
        { ...uiDefaults, font: 'Comic "Sans' },
        { ...uiDefaults, "font.lineHeight": 1 },
        { ...uiDefaults, "font.lineHeight": 2 },
        { ...uiDefaults, "font.lineHeight": 1.6 },
        { ...uiDefaults, "font.lineHeight": 0.99 },
        { ...uiDefaults, "font.lineHeight": 2.01 },
        { ...uiDefaults, "font.lineHeight": 1.15 },
        { ...uiDefaults, "font.lineHeight": 1.1 + 0.05 },
        { ...uiDefaults, "font.lineHeight": 1.455 },
        { ...uiDefaults, "font.lineHeight": Number.NaN },
        { ...uiDefaults, "font.lineHeight": Number.POSITIVE_INFINITY },
        { ...uiDefaults, "font.lineHeight": "1.5" },
      ].map((each) => Option.isSome(options(each))),
      statuses: Object.keys(set?.responses ?? {}).toSorted(),
      value: [{ value: "dark" }, { value: { any: ["json", 1] } }, {}, { other: 2, value: 1 }].map(
        (each) => Option.isSome(Schema.decodeUnknownOption(UiValue, requestParseOptions)(each))
      ),
    }).toStrictEqual({
      defaults: {
        aliases: [],
        "conversation.activity": "all",
        "conversation.colors": "theme",
        "conversation.dateFormat": "full",
        "conversation.layout": "columns",
        "conversation.maxWidth": "none",
        "conversation.nickBrackets": true,
        "conversation.nickPrefix": true,
        "conversation.nickWidth": 16,
        "conversation.spacing": 0.3,
        "conversation.timeFormat": "HH:mm",
        font: "system",
        "font.lineHeight": 1.45,
        "font.size": 14,
        "input.enter": "send",
        "input.nickSuffix": ": ",
        "input.spellcheck": true,
        logs: "info",
        "members.width": 18,
        previews: "off",
        "previews.animate": true,
        "previews.conversations": {},
        "previews.mediaHeight": "medium",
        "previews.players": [
          "www.youtube-nocookie.com",
          "player.vimeo.com",
          "w.soundcloud.com",
          "bandcamp.com",
          "open.spotify.com",
          "player.twitch.tv",
        ],
        "previews.start": "open",
        "sidebar.networks": [],
        "sidebar.order": [],
        "sidebar.pinned": [],
        theme: "system",
        "theme.dark": "dark",
        "theme.imported": [],
        "theme.light": "light",
        "unread.markRead": "latest",
        "unread.muted": [],
        "unread.quietBots": false,
      },
      names: [
        "aliases",
        "conversation.activity",
        "conversation.colors",
        "conversation.dateFormat",
        "conversation.layout",
        "conversation.maxWidth",
        "conversation.nickBrackets",
        "conversation.nickPrefix",
        "conversation.nickWidth",
        "conversation.spacing",
        "conversation.timeFormat",
        "font",
        "font.lineHeight",
        "font.size",
        "input.enter",
        "input.nickSuffix",
        "input.spellcheck",
        "logs",
        "members.width",
        "previews",
        "previews.animate",
        "previews.conversations",
        "previews.mediaHeight",
        "previews.players",
        "previews.start",
        "sidebar.networks",
        "sidebar.order",
        "sidebar.pinned",
        "theme",
        "theme.dark",
        "theme.imported",
        "theme.light",
        "unread.markRead",
        "unread.muted",
        "unread.quietBots",
      ],
      option: ["conversation.timeFormat", "theme", "conversation.activity", null, null, null],
      options: [
        true,
        false,
        false,
        true,
        false,
        true,
        false,
        false,
        false,
        true,
        true,
        true,
        true,
        false,
        false,
        false,
        false,
        false,
        true,
        true,
        true,
        false,
        false,
        true,
        false,
        false,
        false,
        false,
        false,
      ],
      statuses: ["200", "400", "401", "403", "409", "500"],
      value: [true, true, false, false],
    });
  });

  it("reads a ui option's name kept as the option it names, and no other", () => {
    expect(
      ["font.size", "size", "time", "conversation.timeFormat", "nope", ""].map(uiNameKept)
    ).toStrictEqual([
      "font.size",
      undefined,
      undefined,
      "conversation.timeFormat",
      undefined,
      undefined,
    ]);
  });

  it("takes aliases as names of lower-case words that each stand for one command line, each named once, at most 64, and keeps the good of a value refused whole", () => {
    const aliases = Schema.decodeUnknownOption(Aliases);
    const line = Schema.decodeUnknownOption(AliasLine);
    const name = Schema.decodeUnknownOption(AliasName);
    const mine = { line: "/join $1", name: "j" };

    const many = uiValueKept("aliases", numbered(70));

    expect({
      cap: [64, 65].map((count) => Option.isSome(aliases(numbered(count)))),
      default: uiDefaults.aliases,
      kept: [
        uiValueKept("aliases", [
          mine,
          { line: "/me $*", name: "Bad Name" },
          { ...mine, line: "/x" },
        ]),
        Array.isArray(many) ? many.length : undefined,
        uiValueKept("aliases", "j"),
        uiValueKept("aliases", [mine]),
      ],
      lines: [
        "/join $1",
        "/me $*",
        "/x",
        "",
        "join #a",
        "//join",
        "/",
        "/ join",
        " /join",
        "/join ",
        "/join\n/part",
        "/join\u0000",
        `/${"x".repeat(511)}`,
        `/${"x".repeat(512)}`,
        "/join \uD800",
        "/$*",
        "/join\u00A0$1",
        "/j$1",
      ].map((each) => Option.isSome(line(each))),
      names: [
        "j",
        "join-quiet",
        "a1",
        "x".repeat(32),
        "J",
        "-j",
        "j-",
        "j--k",
        "",
        "x".repeat(33),
        "j k",
      ].map((each) => Option.isSome(name(each))),
      option: Option.isSome(Schema.decodeOption(UiOptions)({ ...uiDefaults, aliases: [mine] })),
      twice: Option.isSome(aliases([mine, mine])),
    }).toStrictEqual({
      cap: [true, false],
      default: [],
      kept: [[mine], 64, undefined, [mine]],
      lines: [
        true,
        true,
        true,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        false,
        false,
        false,
        false,
        false,
      ],
      names: [true, true, true, true, false, false, false, false, false, false, false],
      option: true,
      twice: false,
    });
  });

  it("takes a font by name, or a family by its own name that is always one quoted CSS family, and refuses the rest", () => {
    expect({
      families: [
        "Fira Code",
        "DejaVu Sans Mono",
        "Noto Sans CJK JP",
        "思源黑体",
        "x".repeat(64),
      ].map(font),
      // A name served is one, never a family, and in another case it is neither, so each
      // font has one value.
      named: ["system", "inter", "ibm-plex-mono"].map((each) => {
        const decoded = font(each);

        return decoded === null ? null : isFontName(decoded);
      }),
      namedInAnotherCase: ["Inter", "SYSTEM", "IBM-Plex-Mono", "System-Sans"].map(font),
      refused: [
        "",
        " ",
        " Fira Code",
        "Fira Code ",
        'Fira" Code',
        String.raw`Fira\ Code`,
        String.raw`Fira\22 Code`,
        "Fira\nCode",
        "Fira\u0000Code",
        "Fira\u007FCode",
        "Fira\u0085Code",
        "Fira\uD800Code",
        "x".repeat(65),
        42,
        null,
      ].map(font),
    }).toStrictEqual({
      families: ["Fira Code", "DejaVu Sans Mono", "Noto Sans CJK JP", "思源黑体", "x".repeat(64)],
      named: [true, true, true],
      namedInAnotherCase: [null, null, null, null],
      refused: Array.from({ length: 15 }, () => null),
    });
  });

  it("reads ui.previews.start kept as summary or chip as closed, and open as open", () => {
    expect(
      ["open", "summary", "chip", "closed", "folded"].map((value) =>
        uiValueKept("previews.start", value)
      )
    ).toStrictEqual(["open", "closed", "closed", "closed", undefined]);
  });

  it("reads Previews journaled as links only as text, in ui.previews and in each Timeline's own", () => {
    const one = "00000000000002-00000000-00000000";
    const two = "00000000000003-00000000-00000000";

    expect({
      byTimeline: uiValueKept("previews.conversations", { [one]: "links only", [two]: "on" }),
      byTimelineRefused: uiValueKept("previews.conversations", { [one]: "links" }),
      shown: ["links only", "text", "on", "links", "Links Only"].map((each) =>
        uiValueKept("previews", each)
      ),
    }).toStrictEqual({
      byTimeline: { [one]: "text", [two]: "on" },
      byTimelineRefused: undefined,
      shown: ["text", "text", "on", undefined, undefined],
    });
  });

  it("reads a font journaled before as it was, and a family as written, as plain text both ways", () => {
    const codec = Schema.toCodecJson(UiOptions.fields.font);

    expect({
      kept: ["system", "ibm-plex-mono", "inter", "Fira Code", "Inter", 'a"b'].map((each) =>
        uiValueKept("font", each)
      ),
      wire: ["system", "ibm-plex-mono", "Fira Code"].map((each) =>
        Schema.encodeSync(codec)(Schema.decodeSync(codec)(each))
      ),
    }).toStrictEqual({
      kept: ["system", "ibm-plex-mono", "inter", "Fira Code", undefined, undefined],
      wire: ["system", "ibm-plex-mono", "Fira Code"],
    });
  });

  it("carries the ui options whole with the last Change's sequence as the event id, from 0 for none", () => {
    const wire = [
      {
        data: '{"options":{"aliases":[],"conversation.activity":"all","conversation.colors":"theme","conversation.dateFormat":"full","conversation.layout":"columns","conversation.maxWidth":"none","conversation.nickBrackets":true,"conversation.nickPrefix":true,"conversation.nickWidth":16,"conversation.spacing":0.3,"conversation.timeFormat":"HH:mm","font":"system","font.lineHeight":1.45,"font.size":14,"input.enter":"send","input.nickSuffix":": ","input.spellcheck":true,"logs":"info","members.width":18,"previews":"off","previews.animate":true,"previews.conversations":{},"previews.mediaHeight":"medium","previews.players":["www.youtube-nocookie.com","player.vimeo.com","w.soundcloud.com","bandcamp.com","open.spotify.com","player.twitch.tv"],"previews.start":"open","sidebar.networks":[],"sidebar.order":[],"sidebar.pinned":[],"theme":"system","theme.dark":"dark","theme.imported":[],"theme.light":"light","unread.markRead":"latest","unread.muted":[],"unread.quietBots":false},"sequence":0}',
        event: "changed",
        id: "0",
      },
      {
        data: '{"options":{"aliases":[],"conversation.activity":"quiet","conversation.colors":"theme","conversation.dateFormat":"full","conversation.layout":"columns","conversation.maxWidth":"none","conversation.nickBrackets":true,"conversation.nickPrefix":true,"conversation.nickWidth":16,"conversation.spacing":0.3,"conversation.timeFormat":"HH:mm:ss","font":"ibm-plex-mono","font.lineHeight":1.45,"font.size":16,"input.enter":"newline","input.nickSuffix":", ","input.spellcheck":false,"logs":"info","members.width":18,"previews":"off","previews.animate":true,"previews.conversations":{},"previews.mediaHeight":"medium","previews.players":["www.youtube-nocookie.com","player.vimeo.com","w.soundcloud.com","bandcamp.com","open.spotify.com","player.twitch.tv"],"previews.start":"open","sidebar.networks":[],"sidebar.order":[],"sidebar.pinned":[],"theme":"dark","theme.dark":"dark","theme.imported":[],"theme.light":"light","unread.markRead":"latest","unread.muted":[],"unread.quietBots":false},"sequence":9}',
        event: "changed",
        id: "9",
      },
      { data: "{}", event: "heartbeat" },
    ];

    const decoded = wire.map((event) => Schema.decodeUnknownSync(UiEvent)(event));

    expect({
      encoded: decoded.map((event) => Schema.encodeSync(UiEvent)(event)),
      ids: decoded.map((event) => (event.event === "changed" ? event.id : undefined)),
      negative: Option.isSome(
        Schema.decodeOption(UiInForce)({ options: uiDefaults, sequence: -1 })
      ),
    }).toStrictEqual({ encoded: wire, ids: [0, 9, undefined], negative: false });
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
        nicks: [{ end: 2, start: 0 }],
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
