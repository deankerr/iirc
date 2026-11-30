import { Authorization, DaemonApi } from "@iirc/api";
import type { LinkRead } from "@iirc/api";
import { Effect, Layer, Option } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";
import { describe, expect, it } from "vitest";

import { DaemonClient } from "../app/daemon-client.ts";
import { resolve } from "./resolve.ts";

/** What YouTube's oEmbed answered for this video, cut to what a Preview shows. */
const answered = {
  author_name: "jawed",
  thumbnail_url: "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
  title: "Me at the zoo",
};

/** The client side of the sign-in check, which a browser's cookie answers by itself. */
const signedIn = HttpApiMiddleware.layerClient(Authorization, ({ next, request }) => next(request));

/** Where the Daemon is, for the client the resolver asks it through. */
const daemon = "https://daemon.test";

/** An answer to a request: a response, or a failure to connect. */
type Answer = Response | "unreachable";

/**
 * Resolves a link over a network that answers as told, and the addresses it was asked for.
 * The Daemon is reached through its own typed client, over the same network, so what it is
 * asked and answers is what goes over the wire.
 * @param link - The link.
 * @param answer - The answer to every request, by its address.
 * @returns The Preview, or nothing, the addresses asked, and the headers sent to each site.
 */
const resolved = async (link: string, answer: (url: URL) => Answer) => {
  const asked: string[] = [];

  const headers: Record<string, string>[] = [];

  const network = HttpClient.make((request, url) => {
    asked.push(url.href);

    if (url.origin !== daemon) {
      headers.push({ ...request.headers });
    }

    const response = answer(url);

    return response === "unreachable"
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          })
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, response));
  });

  const client = Layer.effect(
    DaemonClient,
    HttpApiClient.make(DaemonApi, { baseUrl: daemon })
  ).pipe(Layer.provide(signedIn));

  const preview = await Effect.runPromise(
    resolve(link).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.provide(client),
      Effect.provideService(HttpClient.HttpClient, network)
    )
  );

  return { asked, headers, preview };
};

/**
 * An answer of JSON.
 * @param body - A read, or what a site answers.
 * @param status - Its status.
 * @returns The response.
 */
const json = (body: LinkRead | Readonly<Record<string, string>>, status = 200) =>
  Response.json(body, { status });

/**
 * The address the Daemon is asked to read a link at.
 * @param link - The link.
 * @returns The address.
 */
const reading = (link: string) => `${daemon}/api/links/read?link=${encodeURIComponent(link)}`;

/**
 * A network on which the Daemon answers its read as given, and any site answers nothing.
 * @param read - What the Daemon read.
 * @returns The network's answers.
 */
const daemonReads =
  (read: LinkRead) =>
  (url: URL): Answer =>
    url.origin === daemon ? json(read) : "unreachable";

describe(resolve, () => {
  it("shows a media link at once, with no request", async () => {
    await expect(
      resolved("https://example.org/cat.png", () => "unreachable")
    ).resolves.toStrictEqual({
      asked: [],
      headers: [],
      preview: {
        link: "https://example.org/cat.png",
        media: { _tag: "Image", animated: false, src: "https://example.org/cat.png" },
      },
    });
  });

  // A header beyond the few a browser lets through unasked, such as a trace header, makes
  // the browser ask the site first, and YouTube's oEmbed refuses to be asked, so nothing
  // would show.
  it("reads a YouTube link's oEmbed once, with no header, and shows its title and poster under a player", async () => {
    await expect(
      resolved("https://youtu.be/jNQXAC9IVRw?t=42", () => json(answered))
    ).resolves.toStrictEqual({
      asked: [
        "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DjNQXAC9IVRw",
      ],
      headers: [{}],
      preview: {
        link: "https://youtu.be/jNQXAC9IVRw?t=42",
        media: {
          _tag: "Player",
          frame:
            "https://www.youtube-nocookie.com/embed/jNQXAC9IVRw?autoplay=1&playsinline=1&start=42",
          poster: "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
        },
        words: { description: "jawed", site: "YouTube", title: "Me at the zoo" },
      },
    });
  });

  it.each([
    ["refused", () => json({ error: "Not Found" }, 404)],
    [
      "not JSON",
      () => new Response("<html>sorry</html>", { headers: { "content-type": "text/html" } }),
    ],
    ["JSON of another shape", () => json({ name: "Me at the zoo" })],
    ["unreachable", () => "unreachable" as const],
  ])("shows nothing when the read is %s", async (_why, answer) => {
    const { asked, preview } = await resolved("https://youtu.be/jNQXAC9IVRw", answer);

    expect({ asked: asked.length, preview }).toStrictEqual({ asked: 1, preview: undefined });
  });

  const article = "https://example.org/article";

  const page = {
    description: "What the article is about.",
    image: { link: "https://example.org/cover.jpg", size: null },
    kind: "page",
    link: article,
    site: "Example",
    title: "An article",
  } as const satisfies LinkRead;

  it("asks the Daemon for a page, and shows its words and its image", async () => {
    await expect(resolved(article, daemonReads(page))).resolves.toStrictEqual({
      asked: [reading(article)],
      headers: [],
      preview: {
        link: article,
        media: { _tag: "Image", animated: false, src: "https://example.org/cover.jpg" },
        words: { description: "What the article is about.", site: "Example", title: "An article" },
      },
    });
  });

  it.each([
    ["no image", null],
    ["an image the page may not load", { link: "http://example.org/cover.jpg", size: null }],
  ])("shows a page with %s as its words alone", async (_case, image) => {
    const { preview } = await resolved(article, daemonReads({ ...page, image }));

    expect(preview).toStrictEqual({
      link: article,
      words: { description: "What the article is about.", site: "Example", title: "An article" },
    });
  });

  it("titles a page that states no title by its site's name", async () => {
    const { preview } = await resolved(
      article,
      daemonReads({ ...page, description: null, image: null, title: null })
    );

    expect(preview).toStrictEqual({ link: article, words: { title: "Example" } });
  });

  it("titles a page that states only an image by its host, over the image", async () => {
    const { preview } = await resolved(
      article,
      daemonReads({ ...page, description: null, site: null, title: null })
    );

    expect(preview).toStrictEqual({
      link: article,
      media: { _tag: "Image", animated: false, src: "https://example.org/cover.jpg" },
      words: { title: "example.org" },
    });
  });

  it("shows a page's GIF as an image that moves, so reduced motion holds it", async () => {
    const { preview } = await resolved(
      article,
      daemonReads({ ...page, image: { link: "https://example.org/cover.gif", size: null } })
    );

    expect(preview?.media).toStrictEqual({
      _tag: "Image",
      animated: true,
      src: "https://example.org/cover.gif",
    });
  });

  it.each([
    ["image", "image/gif", { _tag: "Image", animated: true, src: "https://cdn.example.org/a1" }],
    ["image", "image/jpeg", { _tag: "Image", animated: false, src: "https://cdn.example.org/a1" }],
    ["video", "video/mp4", { _tag: "Video", src: "https://cdn.example.org/a1" }],
    ["audio", "audio/mpeg", { _tag: "Sound", src: "https://cdn.example.org/a1" }],
  ] as const)(
    "shows a link with no extension the Daemon says is %s of %s as that media",
    async (media, type, shown) => {
      const link = "https://cdn.example.org/a1";
      const { preview } = await resolved(link, daemonReads({ kind: "media", link, media, type }));

      expect(preview).toStrictEqual({ link, media: shown });
    }
  );

  it("shows a plain text's first lines, under its file's name and its host", async () => {
    const link = "https://paste.example.org/raw/build.log";
    const lines = "step 1: ok\nstep 2: <b>failed</b>";
    const { preview } = await resolved(link, daemonReads({ kind: "text", lines, link }));

    expect(preview).toStrictEqual({
      link,
      words: { description: lines, site: "paste.example.org", title: "build.log" },
    });
  });

  it("runs the rules once more where the Daemon's read ended, and a rule that matches takes over", async () => {
    const short = "https://short.example/v";
    const video = "https://www.youtube.com/watch?v=jNQXAC9IVRw";

    const { asked, preview } = await resolved(short, (url) =>
      url.origin === daemon
        ? json({ ...page, link: video, title: "YouTube" } satisfies LinkRead)
        : json(answered)
    );

    expect({ asked, media: preview?.media?._tag, title: preview?.words?.title }).toStrictEqual({
      asked: [
        reading(short),
        "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DjNQXAC9IVRw",
      ],
      media: "Player",
      title: "Me at the zoo",
    });
  });

  it("shows the X post a `t.co` link ends at, read from FxEmbed", async () => {
    const short = "https://t.co/abc123";
    const post = "https://x.com/jack/status/20";

    const { asked, preview } = await resolved(short, (url) =>
      url.origin === daemon
        ? json({ ...page, link: post, title: "X" } satisfies LinkRead)
        : Response.json({
            tweet: {
              author: { name: "jack", screen_name: "jack" },
              text: "just setting up my twttr",
            },
          })
    );

    expect({ asked, preview }).toStrictEqual({
      asked: [reading(short), "https://api.fxtwitter.com/status/20"],
      preview: {
        link: post,
        words: { description: "just setting up my twttr", site: "X", title: "jack (@jack)" },
      },
    });
  });

  it.each([
    ["not found", () => json({ code: "404", message: "NOT_FOUND" }, 404)],
    [
      "a page, not JSON",
      () => new Response("<html>Sorry, that post doesn't exist</html>", { status: 200 }),
    ],
    ["unreachable", () => "unreachable" as const],
  ])("shows nothing for an X post when FxEmbed's read is %s", async (_why, answer) => {
    const { asked, preview } = await resolved("https://x.com/jack/status/20", answer);

    expect({ asked, preview }).toStrictEqual({
      asked: ["https://api.fxtwitter.com/status/20"],
      preview: undefined,
    });
  });

  it("shows a shortened link to a media file as the media, with no second read", async () => {
    const short = "https://short.example/c";
    const cat = "https://example.org/cat.png";

    await expect(
      resolved(short, daemonReads({ kind: "media", link: cat, media: "image", type: "image/png" }))
    ).resolves.toStrictEqual({
      asked: [reading(short)],
      headers: [],
      preview: { link: cat, media: { _tag: "Image", animated: false, src: cat } },
    });
  });

  it("never asks the Daemon twice, where its read ended at another page", async () => {
    const short = "https://short.example/p";
    const { asked, preview } = await resolved(short, daemonReads(page));

    expect({ asked, title: preview?.words?.title }).toStrictEqual({
      asked: [reading(short)],
      title: "An article",
    });
  });

  it("shows nothing where the rule that took over reads nothing", async () => {
    const { asked, preview } = await resolved("https://short.example/v", (url) =>
      url.origin === daemon
        ? json({ ...page, link: "https://youtu.be/jNQXAC9IVRw" } satisfies LinkRead)
        : json({ error: "Not Found" }, 404)
    );

    expect({ asked: asked.length, preview }).toStrictEqual({ asked: 2, preview: undefined });
  });

  it("asks the Daemon for a Tumblr post at Tumblr's main host", async () => {
    const at = "https://www.tumblr.com/staff/123";

    const { asked } = await resolved(
      "https://staff.tumblr.com/post/123/a-slug",
      daemonReads({ ...page, link: at })
    );

    expect(asked).toStrictEqual([reading(at)]);
  });

  it.each([
    ["answers nothing", () => json({ kind: "nothing" })],
    ["refuses the read", () => json({ _tag: "Unauthorized" }, 401)],
    ["fails", () => json({ error: "boom" }, 500)],
    ["answers what is no read", () => json({ kind: "page" })],
    ["is unreachable", () => "unreachable" as const],
    [
      "answers media the page may not load",
      () =>
        json({ kind: "media", link: "http://example.org/a", media: "image", type: "image/png" }),
    ],
  ])("shows nothing when the Daemon %s", async (_why, answer) => {
    const { asked, preview } = await resolved(article, answer);

    expect({ asked, preview }).toStrictEqual({ asked: [reading(article)], preview: undefined });
  });
});
