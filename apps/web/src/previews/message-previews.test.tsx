// @vitest-environment happy-dom
import { NetworkEntry, NetworkId, TimelineItem, TimelineList, uiDefaults } from "@iirc/api";
import type { LinkRead, PreviewsShown } from "@iirc/api";
import { initialOptions } from "@iirc/frontend/options";
import type { TimelinesEvent } from "@iirc/frontend/timelines";
import { initialTimelines, reduceTimelines } from "@iirc/frontend/timelines";
import { Schema } from "effect";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deviceUi } from "../options/device.ts";
import { optionsState } from "../options/state.ts";
import { timelinesState } from "../timelines/atoms.ts";
import { LinkPreviews, MessagePreviews } from "./message-previews.tsx";
import { drawn, restored } from "./testing/drawn.tsx";

// React warns about updates outside `act` unless told this is a test.
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/**
 * Answers each read of the Daemon as given, or with nothing, and anything else as not found,
 * counting every request the page makes.
 * @param reads - What the Daemon read, by the link it is asked for.
 * @returns The requests made.
 */
const answering = (reads: Readonly<Record<string, LinkRead>> = {}) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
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

/**
 * What each Preview drawn shows, by its media's tag and address.
 * @param container - Where they are drawn.
 * @returns Each one's media.
 */
const mediaIn = (container: HTMLElement) =>
  [...container.querySelectorAll("li [data-media]")].map((box) => {
    const element = box.querySelector("img, video, audio");

    return [element?.tagName.toLowerCase(), element?.getAttribute("src")];
  });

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
  const fetched = answering(reads);
  const container = await drawn(<LinkPreviews text={text} />);

  await vi.waitFor(() => {
    expect(container.querySelectorAll("li")).toHaveLength(shown);
  });

  const words = [...container.querySelectorAll("li [data-words] > div:not([data-media])")].map(
    (preview) => preview.textContent
  );

  return { media: mediaIn(container), requests: fetched.mock.calls.length, words };
};

const timeline = "00000000000001-00000000-00000000";

/**
 * A Message in a Timeline, as the Daemon gives it.
 * @param text - What was said.
 * @param target - Whom it was said to: a Channel, or `self` for a Direct Message.
 * @returns The item.
 */
const messageItem = (text: string, target: string) =>
  Schema.decodeSync(TimelineItem)({
    answered: null,
    changed: 1,
    content: {
      _tag: "Message",
      answers: null,
      at: { _tag: "Unknown" },
      bot: false,
      context: null,
      id: { _tag: "Unknown" },
      kind: "Privmsg",
      live: true,
      nicks: [],
      ours: null,
      prefix: null,
      sender: "peer",
      tags: [],
      target,
      text,
    },
    level: "Message",
    network: "alpha",
    position: `${(2n ** 53n).toString(16).padStart(14, "0")}-${"1".padStart(14, "0")}-00000000`,
    sequence: 1,
    timeline,
  });

/** The Network's Timelines as read, the one Messages are drawn in a Direct Message's. */
const directListed: readonly TimelinesEvent[] = [
  {
    _tag: "NetworksRead",
    entries: [
      Schema.decodeSync(NetworkEntry)({
        _tag: "Live",
        life: 1,
        network: "alpha",
        status: { _tag: "Running" },
      }),
    ],
  },
  {
    _tag: "ListRead",
    after: undefined,
    network: Schema.decodeSync(NetworkId)("alpha"),
    page: Schema.decodeSync(TimelineList)({
      more: false,
      projection: { _tag: "Running" },
      through: 1,
      timelines: [
        {
          changed: 1,
          closed: false,
          detached: false,
          head: null,
          id: timeline,
          key: "peer",
          kind: "Direct",
          latest: null,
          life: 1,
          name: "peer",
          network: "alpha",
          read: null,
          removed: false,
          unread: {
            activity: 0,
            botDirect: 0,
            botMessages: 0,
            direct: 0,
            highlights: 0,
            messages: 0,
          },
        },
      ],
      version: 1,
    }),
  },
];

/**
 * Draws a Message's Previews with the options under `ui` read as given, in a Direct
 * Message's Timeline.
 * @param element - The Message's Previews.
 * @param previews - `ui.previews` for every device, `off` with no option set.
 * @returns Where they are drawn.
 */
const drawnWith = async (element: ReactElement, previews: PreviewsShown = uiDefaults.previews) => {
  let timelines = initialTimelines;

  for (const event of directListed) {
    timelines = reduceTimelines(timelines, event);
  }

  return await drawn(element, [
    [
      optionsState,
      { ...initialOptions, ui: { options: { ...uiDefaults, previews }, sequence: 1 } },
    ],
    [deviceUi, {}],
    [timelinesState, timelines],
  ]);
};

const page: LinkRead = {
  description: "What the article is about.",
  image: { link: "https://example.org/cover.jpg", size: null },
  kind: "page",
  link: "https://example.org/article",
  site: "Example",
  title: "An article",
};

describe(MessagePreviews, () => {
  afterEach(restored);

  it("shows no Preview and asks for nothing with no option set, where on shows them", async () => {
    const fetched = answering({ [page.link]: page });
    const text = `https://example.org/cat.png and ${page.link}`;
    const off = await drawnWith(<MessagePreviews item={messageItem(text, "#iirc")} />);
    const on = await drawnWith(<MessagePreviews item={messageItem(text, "#iirc")} />, "on");

    await vi.waitFor(() => {
      expect(on.querySelectorAll("li")).toHaveLength(2);
    });

    // The one request made is the one the Message drawn with Previews on made.
    expect({
      off: off.querySelectorAll("li").length,
      requests: fetched.mock.calls.length,
    }).toStrictEqual({
      off: 0,
      requests: 1,
    });
  });

  it("shows a Direct Message's Previews, media and all, with no press when they are on", async () => {
    answering();

    const container = await drawnWith(
      <MessagePreviews item={messageItem("https://example.org/cat.png", "self")} />,
      "on"
    );

    await vi.waitFor(() => {
      expect(mediaIn(container)).toStrictEqual([["img", "https://example.org/cat.png"]]);
    });
  });
});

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
