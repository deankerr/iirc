import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { UiOptions, mutedCap, uiDefaults, uiSharedOnly } from "./ui.ts";

describe("ui.previews", () => {
  it("is off or on, off to start, which a device may override, and each conversation's own every device shares", () => {
    const options = Schema.decodeUnknownOption(UiOptions);

    expect({
      default: uiDefaults.previews,
      deviceOverrides: uiSharedOnly.has("previews"),
      shared: uiSharedOnly.has("previews.conversations"),
      taken: ["off", "on", "text", "links only", "On", true].map((previews) =>
        Option.isSome(options({ ...uiDefaults, previews }))
      ),
    }).toStrictEqual({
      default: "off",
      deviceOverrides: false,
      shared: true,
      taken: [true, true, false, false, false, false],
    });
  });
});

describe("ui.previews.conversations", () => {
  const timeline = "0000000000001a-00000000-00000001";

  it("keeps no entry whose key is not a Timeline's id", () => {
    const options = Schema.decodeUnknownSync(UiOptions);

    expect(
      options({ ...uiDefaults, "previews.conversations": { "#iirc": "on", [timeline]: "off" } })[
        "previews.conversations"
      ]
    ).toStrictEqual({ [timeline]: "off" });
  });
});

describe("ui.sidebar", () => {
  it("start empty, name ids that may have gone, and refuse a list naming one twice", () => {
    const options = Schema.decodeUnknownOption(UiOptions);
    const a = "00000000000001-00000001-00000000";

    const decodes = (extra: Readonly<Record<string, readonly string[]>>) =>
      Option.isSome(options({ ...uiDefaults, ...extra }));

    expect({
      default: [
        uiDefaults["sidebar.networks"],
        uiDefaults["sidebar.order"],
        uiDefaults["sidebar.pinned"],
      ],
      gone: decodes({ "sidebar.networks": ["libera", "gone"], "sidebar.pinned": [a] }),
      twice: [
        decodes({ "sidebar.networks": ["libera", "libera"] }),
        decodes({ "sidebar.order": [a, a] }),
        decodes({ "sidebar.pinned": [a, a] }),
      ],
    }).toStrictEqual({
      default: [[], [], []],
      gone: true,
      twice: [false, false, false],
    });
  });
});

const ids = (count: number) =>
  Array.from(
    { length: count },
    (_, at) => `00000000000001-${String(at).padStart(8, "0")}-00000000`
  );

describe("ui.unread.muted", () => {
  it("starts empty, names ids that may have gone, and refuses one named twice or past the cap", () => {
    const options = Schema.decodeUnknownOption(UiOptions);

    const decodes = (muted: readonly string[]) =>
      Option.isSome(options({ ...uiDefaults, "unread.muted": muted }));

    expect({
      cap: [decodes(ids(mutedCap)), decodes(ids(mutedCap + 1))],
      default: uiDefaults["unread.muted"],
      gone: decodes(ids(2)),
      twice: decodes([...ids(1), ...ids(1)]),
    }).toStrictEqual({
      cap: [true, false],
      default: [],
      gone: true,
      twice: false,
    });
  });
});
