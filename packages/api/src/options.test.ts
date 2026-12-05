import { describe, expect, it } from "vitest";

import { ownerDefaults, ownerOptionNames } from "./options.ts";

describe("the options under away and telemetry", () => {
  it("are named in full, and none starts as anything", () => {
    expect({ defaults: ownerDefaults, names: ownerOptionNames }).toStrictEqual({
      defaults: {},
      names: ["away.after", "away.message", "telemetry.otlp.endpoint"],
    });
  });
});
