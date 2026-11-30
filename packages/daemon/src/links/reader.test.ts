import { describe, expect, it } from "@effect/vitest";
import type { LinkRead } from "@iirc/api";
import { Duration, Effect, Fiber, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Dns } from "effect/net";
import { TestClock } from "effect/testing";

import { limits, makeLinkReader } from "./reader.ts";

/** One request a stand-in site was sent. */
interface Asked {
  /** The address connected to. */
  readonly address: string;
  /** The name it was asked by. */
  readonly host: string;
  readonly path: string;
  readonly agent: string;
  readonly serverName: string | undefined;
}

type Site = (signal: AbortSignal) => Response | Promise<Response>;

const zone = Dns.layerStatic({
  hosts: {
    "example.com": ["93.184.215.14"],
    "inside.example": ["10.1.2.3"],
    "mixed.example": ["93.184.215.15", "127.0.0.1"],
    "other.example": ["93.184.215.16"],
    "www.reddit.com": ["151.101.1.140"],
  },
});

/** What a request gives that a site looks at: Bun's `tls` sits beside the standard fields. */
const Sent = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  tls: Schema.optionalKey(Schema.Struct({ serverName: Schema.optionalKey(Schema.String) })),
});

const sent = Schema.decodeUnknownSync(Sent);

/**
 * Stands in for the network: each site by its name and path, and what each was asked.
 * @param sites - The sites, keyed by `name/path`.
 * @returns The stand-in, and what it was asked.
 */
const network = (sites: Readonly<Record<string, Site>>) => {
  const asked: Asked[] = [];

  const fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const { headers, tls } = sent(init);
      const signal = init?.signal;
      const host = headers.host ?? "";
      const path = `${url.pathname}${url.search}`;

      asked.push({
        address: url.hostname,
        agent: headers["user-agent"] ?? "",
        host,
        path,
        serverName: tls?.serverName,
      });

      const site = sites[`${host}${path}`];

      return site === undefined || signal === null || signal === undefined
        ? new Response("", { status: 404 })
        : await site(signal);
    },
    { preconnect: globalThis.fetch.preconnect }
  );

  return { asked, fetch };
};

const html =
  (body: string, type = "text/html; charset=utf-8") =>
  () =>
    new Response(body, { headers: { "content-type": type } });

const redirect = (location: string) => () =>
  new Response(null, { headers: { location }, status: 302 });

/**
 * A page in windows-1252, titled "Café", whose é is the one byte 0xE9.
 * @param head - What comes before its title.
 * @returns Its bytes.
 */
const latin = (head: string) =>
  Uint8Array.from(`${head}<title>Caf\u00E9</title>`, (char) => char.codePointAt(0) ?? 0);

/**
 * Redirects, each to the next, ending at a page.
 * @param from - The name of the chain, which starts at `/<from>0`.
 * @param hops - How many redirects.
 * @returns The sites.
 */
const chain = (from: string, hops: number) =>
  Object.fromEntries<Site>([
    ...Array.from({ length: hops }, (_, hop): [string, Site] => [
      `example.com/${from}${hop}`,
      redirect(`/${from}${hop + 1}`),
    ]),
    [`example.com/${from}${hops}`, html(`<title>End</title>`)],
  ]);

/**
 * A page whose words come after a comment of a given size.
 * @param padding - The comment's size.
 * @returns The site.
 */
const padded = (padding: number) =>
  html(`<!--${" ".repeat(padding)}--><meta property="og:title" content="Late">`);

/**
 * A site that never answers, until the read gives up.
 * @param signal - The read's signal.
 * @returns The answer, never.
 */
const silent = async (signal: AbortSignal) => {
  const never = Promise.withResolvers<Response>();

  signal.addEventListener("abort", () => {
    never.reject(new Error("aborted"));
  });

  return await never.promise;
};

/**
 * Runs a test with a reader over a stand-in network.
 * @param sites - The sites.
 * @param test - The test, given the reader and what the sites were asked.
 * @returns The test.
 */
const reading = <A>(
  sites: Readonly<Record<string, Site>>,
  test: (read: (link: string) => Effect.Effect<LinkRead>, asked: Asked[]) => Effect.Effect<A>
) => {
  const { asked, fetch } = network(sites);

  return Effect.gen(function* () {
    const reader = yield* makeLinkReader({ version: "1.2.3" });

    return yield* test(reader.read, asked);
  }).pipe(Effect.provide(zone), Effect.provideService(FetchHttpClient.Fetch, fetch));
};

const page = `<!doctype html><html><head>
<title>The tab's title</title>
<meta property="og:title" content="Fish &amp; chips">
<meta property="og:description" content="  A  plate
 of fish ">
<meta property="og:site_name" content="Example">
<meta property="og:image" content="/fish.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
</head><body><svg><title>a drawing</title></svg></body></html>`;

describe("a page", () => {
  it.effect("answers its words and its image's address, with the size it states", () =>
    reading({ "example.com/": html(page) }, (read) =>
      Effect.gen(function* () {
        expect(yield* read("https://example.com/")).toStrictEqual({
          description: "A plate of fish",
          image: { link: "https://example.com/fish.jpg", size: { height: 630, width: 1200 } },
          kind: "page",
          link: "https://example.com/",
          site: "Example",
          title: "Fish & chips",
        });
      })
    )
  );

  it.effect("has no size where it states none, and falls back to its own first title", () =>
    reading(
      {
        "example.com/": html(
          `<title>Tom &amp; Jerry&#39;s</title><meta name="twitter:image" content="https://cdn.example/a.png"><svg><title>no</title></svg>`
        ),
      },
      (read) =>
        Effect.gen(function* () {
          expect(yield* read("https://example.com/")).toStrictEqual({
            description: null,
            image: { link: "https://cdn.example/a.png", size: null },
            kind: "page",
            link: "https://example.com/",
            site: null,
            title: "Tom & Jerry's",
          });
        })
    )
  );

  it.effect("is decoded by the charset it declares, in its header or its own head", () =>
    reading(
      {
        "example.com/header": () =>
          new Response(latin(""), {
            headers: { "content-type": "text/html; charset=windows-1252" },
          }),
        "example.com/meta": () =>
          new Response(latin(`<meta charset="windows-1252">`), {
            headers: { "content-type": "text/html" },
          }),
      },
      (read) =>
        Effect.gen(function* () {
          const titles = yield* Effect.forEach(["header", "meta"], (path) =>
            read(`https://example.com/${path}`).pipe(
              Effect.map((answer) => (answer.kind === "page" ? answer.title : null))
            )
          );

          expect(titles).toStrictEqual(["Café", "Café"]);
        })
    )
  );

  it.effect("gives an image the size stated beside it, and the first base", () =>
    reading(
      {
        "example.com/": html(
          `<base href="https://first.example/"><base href="https://second.example/">
<meta property="og:image" content="a.png">
<meta property="og:image" content="b.png">
<meta property="og:image:width" content="800">
<meta property="og:image:height" content="600">`
        ),
      },
      (read) =>
        Effect.gen(function* () {
          expect(yield* read("https://example.com/")).toMatchObject({
            image: { link: "https://first.example/a.png", size: null },
          });
        })
    )
  );

  it.effect("takes an image's size however its tags are written, and skips a blank address", () => {
    const sized = `<meta property="og:image:width" content="800"><meta property="og:image:height" content="600">`;

    return reading(
      {
        "example.com/alias": html(
          `<meta property="og:image" content="/a.png"><meta property="og:image:url" content="/a.png">${sized}`
        ),
        "example.com/blank": html(
          `<meta property="og:image" content="/a.png"><meta property="og:image:secure_url" content=" ">${sized}`
        ),
        "example.com/secure-first": html(
          `<meta property="og:image:secure_url" content="https://example.com/a.png"><meta property="og:image" content="http://example.com/a.png">${sized}`
        ),
      },
      (read) =>
        Effect.gen(function* () {
          const images = yield* Effect.forEach(["alias", "blank", "secure-first"], (path) =>
            read(`https://example.com/${path}`).pipe(
              Effect.map((answer) => (answer.kind === "page" ? answer.image : null))
            )
          );

          const size = { height: 600, width: 800 };

          expect(images).toStrictEqual([
            { link: "https://example.com/a.png", size },
            { link: "https://example.com/a.png", size },
            { link: "https://example.com/a.png", size },
          ]);
        })
    );
  });

  it.effect("gives each of several images named by og:image:url its own size", () =>
    reading(
      {
        "example.com/": html(
          `<meta property="og:image:url" content="/a.png"><meta property="og:image:url" content="/b.png"><meta property="og:image:width" content="800"><meta property="og:image:height" content="600">`
        ),
      },
      (read) =>
        Effect.gen(function* () {
          expect(yield* read("https://example.com/")).toMatchObject({
            image: { link: "https://example.com/a.png", size: null },
          });
        })
    )
  );

  it.effect("keeps to the page's own address when its first base is no address", () =>
    reading(
      {
        "example.com/": html(
          `<base href="javascript:void(0)"><base href="https://second.example/"><meta property="og:image" content="a.png">`
        ),
      },
      (read) =>
        Effect.gen(function* () {
          expect(yield* read("https://example.com/")).toMatchObject({
            image: { link: "https://example.com/a.png" },
          });
        })
    )
  );

  it.effect("takes no title from a drawing", () =>
    reading(
      {
        "example.com/": html(
          `<svg><title>Settings</title></svg><meta property="og:description" content="Words">`
        ),
      },
      (read) =>
        Effect.gen(function* () {
          expect(yield* read("https://example.com/")).toMatchObject({ title: null });
        })
    )
  );

  it.effect("that says nothing of itself is nothing", () =>
    reading({ "example.com/": html("<p>hello</p>") }, (read) =>
      Effect.gen(function* () {
        expect(yield* read("https://example.com/")).toStrictEqual({ kind: "nothing" });
      })
    )
  );
});

describe("media", () => {
  it.effect("is told by its type, and its body is never read", () => {
    let pulled = false;

    const body = new ReadableStream(
      {
        pull: () => {
          pulled = true;
        },
      },
      { highWaterMark: 0 }
    );

    return reading(
      {
        "example.com/clip": () =>
          new Response(body, { headers: { "content-type": "video/MP4; codecs=avc1" } }),
      },
      (read) =>
        Effect.gen(function* () {
          expect({ answer: yield* read("https://example.com/clip"), pulled }).toStrictEqual({
            answer: {
              kind: "media",
              link: "https://example.com/clip",
              media: "video",
              type: "video/mp4",
            },
            pulled: false,
          });
        })
    );
  });

  it.effect("closes its connection once read, after a redirect too", () => {
    const signals: AbortSignal[] = [];

    const clip: Site = (signal) => {
      signals.push(signal);

      return new Response(new ReadableStream(), { headers: { "content-type": "video/mp4" } });
    };

    return reading({ "example.com/clip": clip, "example.com/short": redirect("/clip") }, (read) =>
      Effect.gen(function* () {
        yield* Effect.forEach(["https://example.com/clip", "https://example.com/short"], read);

        expect(signals.map((signal) => signal.aborted)).toStrictEqual([true, true]);
      })
    );
  });
});

describe("plain text", () => {
  it.effect("answers its first lines, without the blank ones it starts with", () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);

    return reading(
      { "example.com/log.txt": html(`\n  \r\n${lines.join("\r\n")}`, "text/plain") },
      (read) =>
        Effect.gen(function* () {
          expect(yield* read("https://example.com/log.txt")).toStrictEqual({
            kind: "text",
            lines: lines.slice(0, 10).join("\n"),
            link: "https://example.com/log.txt",
          });
        })
    );
  });
});

describe("redirects", () => {
  it.effect("are followed, and the answer names the address the read ended at", () =>
    reading(
      {
        "example.com/short": redirect("https://other.example/long?id=1#top"),
        "other.example/long?id=1": html(`<meta property="og:title" content="Long">`),
      },
      (read) =>
        Effect.gen(function* () {
          expect(yield* read("https://example.com/short")).toMatchObject({
            kind: "page",
            link: "https://other.example/long?id=1",
            title: "Long",
          });
        })
    )
  );

  it.effect("are followed three times, and a fourth is nothing", () =>
    reading({ ...chain("a", limits.redirects), ...chain("b", limits.redirects + 1) }, (read) =>
      Effect.gen(function* () {
        const kinds = yield* Effect.forEach(["a0", "b0"], (path) =>
          read(`https://example.com/${path}`).pipe(Effect.map((answer) => answer.kind))
        );

        expect(kinds).toStrictEqual(["page", "nothing"]);
      })
    )
  );
});

describe("the address check", () => {
  it.effect("connects to the address it checked, under the link's own name", () =>
    reading({ "example.com/": html(page) }, (read, asked) =>
      Effect.gen(function* () {
        yield* read("https://example.com/");

        expect(asked).toStrictEqual([
          {
            address: "93.184.215.14",
            agent: "iirc/1.2.3 (+https://github.com/deankerr/iirc) bot",
            host: "example.com",
            path: "/",
            serverName: "example.com",
          },
        ]);
      })
    )
  );

  it.effect(
    "refuses a private or loopback address, by name, by literal, and among public ones",
    () =>
      reading({}, (read, asked) =>
        Effect.gen(function* () {
          const answers = yield* Effect.forEach(
            ["https://inside.example/", "http://127.0.0.1/", "https://mixed.example/"],
            read
          );

          expect({ answers, asked }).toStrictEqual({
            answers: [{ kind: "nothing" }, { kind: "nothing" }, { kind: "nothing" }],
            asked: [],
          });
        })
      )
  );

  it.effect("refuses one a redirect leads to", () =>
    reading(
      {
        "example.com/away": redirect("https://inside.example/admin"),
        "inside.example/admin": html(`<title>Router admin</title>`),
      },
      (read, asked) =>
        Effect.gen(function* () {
          expect({
            answer: yield* read("https://example.com/away"),
            hosts: asked.map((each) => each.host),
          }).toStrictEqual({ answer: { kind: "nothing" }, hosts: ["example.com"] });
        })
    )
  );
});

describe("the limits", () => {
  it.effect("a site that never answers is nothing once the time is up, and not before", () =>
    reading(
      {
        "example.com/": silent,
      },
      (read) =>
        Effect.gen(function* () {
          const reading = yield* Effect.forkChild(read("https://example.com/"));

          yield* TestClock.adjust(Duration.subtract(limits.time, Duration.millis(1)));
          const early = reading.pollUnsafe();

          yield* TestClock.adjust(Duration.millis(1));

          expect({ answer: yield* Fiber.join(reading), early }).toStrictEqual({
            answer: { kind: "nothing" },
            early: undefined,
          });
        })
    )
  );

  it.effect("a page is read only as far as the size limit", () =>
    reading(
      {
        "example.com/past": padded(limits.page),
        "example.com/within": padded(limits.page - 100),
      },
      (read) =>
        Effect.gen(function* () {
          const kinds = yield* Effect.forEach(["within", "past"], (path) =>
            read(`https://example.com/${path}`).pipe(Effect.map((answer) => answer.kind))
          );

          expect(kinds).toStrictEqual(["page", "nothing"]);
        })
    )
  );
});

describe("Reddit", () => {
  it.effect("is asked as a crawler, and its block page is nothing", () =>
    reading(
      {
        "www.reddit.com/r/a/comments/1/": html(`<meta property="og:title" content="A post">`),
        "www.reddit.com/r/b/comments/2/": html(`<html><head><title>Reddit</title></head></html>`),
      },
      (read, asked) =>
        Effect.gen(function* () {
          const answers = yield* Effect.forEach(
            ["https://www.reddit.com/r/a/comments/1/", "https://www.reddit.com/r/b/comments/2/"],
            (link) => read(link).pipe(Effect.map((answer) => answer.kind))
          );

          expect({
            agents: asked.map((each) => each.agent.includes("facebookexternalhit")),
            answers,
          }).toStrictEqual({
            agents: [true, true],
            answers: ["page", "nothing"],
          });
        })
    )
  );
});

describe("what is kept", () => {
  it.effect("a second ask makes no second request, until the answer expires", () =>
    reading({ "example.com/": html(page) }, (read, asked) =>
      Effect.gen(function* () {
        yield* read("https://example.com/");
        yield* TestClock.adjust(Duration.subtract(limits.answer, Duration.millis(1)));
        yield* read("https://example.com/");
        const before = asked.length;

        yield* TestClock.adjust(Duration.millis(1));
        yield* read("https://example.com/");

        expect({ after: asked.length, before }).toStrictEqual({ after: 2, before: 1 });
      })
    )
  );

  it.effect("nothing expires sooner than an answer", () =>
    reading({ "example.com/": html(page) }, (read, asked) =>
      Effect.gen(function* () {
        yield* Effect.forEach(["https://example.com/", "https://example.com/gone"], read);
        yield* TestClock.adjust(limits.nothing);
        yield* Effect.forEach(["https://example.com/", "https://example.com/gone"], read);

        expect(asked.map((each) => each.path)).toStrictEqual(["/", "/gone", "/gone"]);
      })
    )
  );

  it.effect("asks at once share one read", () => {
    const gate = Promise.withResolvers<undefined>();

    return reading(
      {
        "example.com/": async () => {
          await gate.promise;

          return html(page)();
        },
      },
      (read, asked) =>
        Effect.gen(function* () {
          const first = yield* Effect.forkChild(read("https://example.com/"));
          const second = yield* Effect.forkChild(read("https://example.com/"));

          // Both have asked once the first request is made and every fiber has had its turn.
          while (asked.length === 0) {
            yield* Effect.yieldNow;
          }

          yield* Effect.yieldNow;
          gate.resolve(undefined);

          const answers = yield* Fiber.joinAll([first, second]);

          expect({ asked: asked.length, same: answers[0] === answers[1] }).toStrictEqual({
            asked: 1,
            same: true,
          });
        })
    );
  });
});
