import { ownerDefaults } from "@iirc/api";
import type { OwnerOptions } from "@iirc/api";
import { Duration, Option } from "effect";
import { describe, expect, it } from "vitest";

import { settingsOf } from "./upload-settings.ts";

const on = (changes: Partial<OwnerOptions>): OwnerOptions => ({
  ...ownerDefaults,
  "uploads.publicUrl": "https://files.example.com",
  ...changes,
});

describe("the uploads settings the options give", () => {
  it("is off, naming the public URL, until it is set, whatever else is", () => {
    expect(
      settingsOf(
        {
          ...ownerDefaults,
          "uploads.expireAfter": 7,
          "uploads.listen": "127.0.0.1:7668",
          "uploads.maxSize": 5,
        },
        "/data"
      )
    ).toStrictEqual({ _tag: "Off", unsetOptions: ["uploads.publicUrl"] });
  });

  it.each([
    {
      expected: {
        expireAfter: Option.none(),
        images: { maxEdge: 2560, process: true },
        listen: Option.none(),
        maxSize: 100_000_000,
      },
      name: "keeps for ever, listens nowhere and makes images smaller while nothing is set",
      options: on({}),
    },
    {
      expected: {
        expireAfter: Option.some(Duration.days(30)),
        images: { maxEdge: 1024, process: false },
        listen: Option.some("[::1]:7668"),
        maxSize: 2048,
      },
      name: "takes the days, the image settings, the listen address and the size from the options",
      options: on({
        "uploads.expireAfter": 30,
        "uploads.images.maxEdge": 1024,
        "uploads.images.process": false,
        "uploads.listen": "[::1]:7668",
        "uploads.maxSize": 2048,
      }),
    },
  ])("is on, and $name", ({ expected, options }) => {
    expect(settingsOf(options, "/data")).toStrictEqual({
      ...expected,
      _tag: "On",
      publicUrl: "https://files.example.com",
      store: { _tag: "Disk", directory: "/data/uploads" },
    });
  });
});
