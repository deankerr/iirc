// @vitest-environment happy-dom
import type { LinkRead } from "@iirc/api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LinkPreviews } from "./message-previews.tsx";
import { drawn, restored } from "./testing/drawn.tsx";

// React warns about updates outside `act` unless told this is a test.
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/**
 * Draws a Message's Previews, with the Daemon answering each read as given, or nothing, and
 * counting every request the page makes meanwhile, once as many Previews show as expected.
 * @param text - The Message's text.
 * @param shown - How many Previews show once every link is worked out.
 * @param reads - What the Daemon read, by the link it is asked for.
 * @returns What each Preview shows, by its words and its media's address, and the requests made.
 */
const previewsOf = async (
  text: string,
  shown: number,
  reads: Readonly<Record<string, LinkRead>> = {}
) => {
  const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const request = new Request(input instanceof Request ? input.url : String(input), {
      method: "GET",
    });

    const url = new URL(request.url, location.href);

    // The Daemon answers once the request has been read, as a server does.
    await request.arrayBuffer();

    return url.pathname === "/api/links/read"
      ? Response.json(reads[url.searchParams.get("link") ?? ""] ?? { kind: "nothing" })
      : Response.json({ error: "Not Found" }, { status: 404 });
  });

  const container = await drawn(<LinkPreviews text={text} />);

  await vi.waitFor(() => {
    expect(container.querySelectorAll("li")).toHaveLength(shown);
  });

  const media = [...container.querySelectorAll("li [data-media]")].map((box) => {
    const element = box.querySelector("img, video, audio");

    return [element?.tagName.toLowerCase(), element?.getAttribute("src")];
  });

  const words = [...container.querySelectorAll("li [data-words] > div:not([data-media])")].map(
    (preview) => preview.textContent
  );

  return { media, requests: fetched.mock.calls.length, words };
};

describe(LinkPreviews, () => {
  afterEach(restored);

  it("shows a link with a media extension at once, with no request made", async () => {
    await expect(previewsOf("look https://example.org/cat.png", 1)).resolves.toStrictEqual({
      media: [["img", "https://example.org/cat.png"]],
      requests: 0,
      words: [],
    });
  });

  it("plays an imgur gifv as video, and shows X's image host as an image", async () => {
    await expect(
      previewsOf(
        "https://i.imgur.com/AbC123.gifv and https://pbs.twimg.com/media/Gab?format=jpg",
        2
      )
    ).resolves.toStrictEqual({
      media: [
        ["video", "https://i.imgur.com/AbC123.mp4"],
        ["img", "https://pbs.twimg.com/media/Gab?format=jpg"],
      ],
      requests: 0,
      words: [],
    });
  });

  it("shows a page link's words and image by the Daemon's read, beside one it reads as nothing", async () => {
    const article = "https://example.org/article";

    await expect(
      previewsOf(`https://example.org/nothing then ${article}`, 1, {
        [article]: {
          description: "What the article is about.",
          image: { link: "https://example.org/cover.jpg", size: null },
          kind: "page",
          link: article,
          site: "Example",
          title: "An article",
        },
      })
    ).resolves.toStrictEqual({
      media: [["img", "https://example.org/cover.jpg"]],
      requests: 2,
      words: ["An articleWhat the article is about.Example"],
    });
  });

  it("draws nothing for a Message none of whose links has a Preview", async () => {
    await expect(previewsOf("https://example.org/page", 0)).resolves.toStrictEqual({
      media: [],
      requests: 1,
      words: [],
    });
  });
});
