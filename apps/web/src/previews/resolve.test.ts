import { Effect, Option } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { describe, expect, it } from "vitest";

import { resolve } from "./resolve.ts";

/** What YouTube's oEmbed answered for this video, cut to what a Preview shows. */
const answered = {
  author_name: "jawed",
  thumbnail_url: "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
  title: "Me at the zoo",
};

/**
 * Resolves a link over a network that answers every request as told, and the addresses it
 * was asked for.
 * @param link - The link.
 * @param answer - The answer to every request: a response, or a failure to connect.
 * @returns The Preview, or nothing, and the addresses asked.
 */
const resolved = async (link: string, answer: () => Response | "unreachable") => {
  const asked: string[] = [];

  const headers: Record<string, string>[] = [];

  const network = HttpClient.make((request, url) => {
    asked.push(url.href);
    headers.push({ ...request.headers });

    const response = answer();

    return response === "unreachable"
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          })
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, response));
  });

  const preview = await Effect.runPromise(
    resolve(link).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.provideService(HttpClient.HttpClient, network)
    )
  );

  return { asked, headers, preview };
};

const json = (body: Readonly<Record<string, string>>, status = 200) =>
  Response.json(body, { status });

describe(resolve, () => {
  it("shows a media link at once, with no request", async () => {
    await expect(resolved("https://example.org/cat.png", () => json({}))).resolves.toStrictEqual({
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

  it("shows nothing for a link left to the Daemon, with no request", async () => {
    await expect(resolved("https://example.org/article", () => json({}))).resolves.toStrictEqual({
      asked: [],
      headers: [],
      preview: undefined,
    });
  });
});
