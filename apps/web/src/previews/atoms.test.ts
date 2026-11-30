import { TimelineId, uiDefaults } from "@iirc/api";
import type { PreviewsShown } from "@iirc/api";
import { initialOptions } from "@iirc/frontend/options";
import { Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vitest";

import { deviceUi } from "../options/device.ts";
import { optionsState } from "../options/state.ts";
import { choosing, previewsShownIn } from "./atoms.ts";

const timeline = Schema.decodeSync(TimelineId)("00000000000001-00000000-00000000");
const other = Schema.decodeSync(TimelineId)("00000000000002-00000000-00000000");

/**
 * Whether the Timeline shows Previews, as this device reads it.
 * @param where - `ui.previews` for every device, or none while it is not yet read; this
 *   device's override, if any; and the Timeline's own choice, if any.
 * @returns Whether it shows them.
 */
const shownWith = ({
  chosen,
  device,
  shared,
}: {
  readonly shared: PreviewsShown | undefined;
  readonly device?: PreviewsShown;
  readonly chosen?: PreviewsShown;
}) => {
  const registry = AtomRegistry.make({
    initialValues: [
      [
        optionsState,
        {
          ...initialOptions,
          ui:
            shared === undefined
              ? undefined
              : {
                  options: {
                    ...uiDefaults,
                    previews: shared,
                    "previews.conversations": chosen === undefined ? {} : { [timeline]: chosen },
                  },
                  sequence: 1,
                },
        },
      ],
      [deviceUi, device === undefined ? {} : { previews: device }],
    ],
  });

  return registry.get(previewsShownIn(timeline));
};

describe(previewsShownIn, () => {
  it("shows nothing with no option set", () => {
    expect(shownWith({ shared: uiDefaults.previews })).toBeFalsy();
  });

  // A conversation's own choice comes first, then this device's override, then `ui.previews`.
  it.each([
    ["on for every device", { shared: "on" }, true],
    ["off on this device over on for every device", { device: "off", shared: "on" }, false],
    ["on on this device over off for every device", { device: "on", shared: "off" }, true],
    [
      "on for the conversation over off on this device",
      { chosen: "on", device: "off", shared: "off" },
      true,
    ],
    [
      "off for the conversation over on on this device",
      { chosen: "off", device: "on", shared: "on" },
      false,
    ],
    // Until the conversations' choices are read, one of them could turn Previews off.
    ["nothing before the shared options are read", { device: "on", shared: undefined }, false],
  ] as const)("%s", (_case, where, shown) => {
    expect(shownWith(where)).toBe(shown);
  });
});

describe(choosing, () => {
  it("makes or removes one conversation's own choice, leaving the others", () => {
    const timelines = { [other]: "on", [timeline]: "on" } as const;

    expect([
      choosing(timelines, timeline, "off"),
      choosing(timelines, timeline, undefined),
      choosing({}, other, undefined),
    ]).toStrictEqual([{ [other]: "on", [timeline]: "off" }, { [other]: "on" }, {}]);
  });
});
