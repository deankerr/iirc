// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { LinkPreviews } from "./message-previews.tsx";
import { drawn, restored } from "./testing/drawn.tsx";

// React warns about updates outside `act` unless told this is a test.
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/**
 * Draws a Message's Previews, counting every request the page makes meanwhile.
 * @param text - The Message's text.
 * @returns What each Preview shows, by its media's address, and how many requests were made.
 */
const previewsOf = async (text: string) => {
  const fetched = vi.spyOn(globalThis, "fetch");
  const container = await drawn(<LinkPreviews text={text} />);

  const media = [...container.querySelectorAll("li [data-media]")].map((box) => {
    const element = box.querySelector("img, video, audio");

    return [element?.tagName.toLowerCase(), element?.getAttribute("src")];
  });

  return { media, requests: fetched.mock.calls.length };
};

describe(LinkPreviews, () => {
  afterEach(restored);

  it("shows a link with a media extension at once, with no request made", async () => {
    await expect(previewsOf("look https://example.org/cat.png")).resolves.toStrictEqual({
      media: [["img", "https://example.org/cat.png"]],
      requests: 0,
    });
  });

  it("plays an imgur gifv as video, and shows X's image host as an image", async () => {
    await expect(
      previewsOf("https://i.imgur.com/AbC123.gifv and https://pbs.twimg.com/media/Gab?format=jpg")
    ).resolves.toStrictEqual({
      media: [
        ["video", "https://i.imgur.com/AbC123.mp4"],
        ["img", "https://pbs.twimg.com/media/Gab?format=jpg"],
      ],
      requests: 0,
    });
  });

  it("shows nothing for a link that yields nothing, beside one that yields a Preview", async () => {
    await expect(
      previewsOf("https://example.org/page then https://example.org/clip.webm")
    ).resolves.toStrictEqual({
      media: [["video", "https://example.org/clip.webm"]],
      requests: 0,
    });
  });

  it("draws nothing for a Message none of whose links has a Preview", async () => {
    const container = await drawn(<LinkPreviews text="https://example.org/page" />);

    expect(container.querySelectorAll("li")).toHaveLength(0);
  });
});
