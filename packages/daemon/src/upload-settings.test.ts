import { ownerDefaults } from "@iirc/api";
import type { OwnerOptions } from "@iirc/api";
import { CredentialName } from "@iirc/protocol/line";
import { Duration, Option, Redacted, Struct } from "effect";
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
        "/data",
        new Map()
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
    expect(settingsOf(options, "/data", new Map())).toStrictEqual({
      ...expected,
      _tag: "On",
      publicUrl: "https://files.example.com",
      store: { _tag: "Disk", directory: "/data/uploads" },
    });
  });

  describe("with storage.type set to s3", () => {
    const bucket = {
      "storage.s3.accessKeyId": CredentialName.make("bucket-id"),
      "storage.s3.bucket": "uploads",
      "storage.s3.endpoint": "https://s3.example.com",
      "storage.s3.region": "auto",
      "storage.s3.secretAccessKey": CredentialName.make("bucket-secret"),
      "storage.type": "s3",
    } as const;

    const secret = Redacted.make("shh");

    const bothHeld = new Map([
      [CredentialName.make("bucket-id"), Redacted.make("AKID")],
      [CredentialName.make("bucket-secret"), secret],
    ]);

    it.each([
      {
        name: "every bucket option and the public URL while none is set",
        options: { ...ownerDefaults, "storage.type": "s3" as const },
        revealed: bothHeld,
        unset: [
          "storage.s3.accessKeyId",
          "storage.s3.bucket",
          "storage.s3.endpoint",
          "storage.s3.region",
          "storage.s3.secretAccessKey",
          "uploads.publicUrl",
        ],
      },
      {
        name: "the one bucket option not set",
        options: on(Struct.omit(bucket, ["storage.s3.region"])),
        revealed: bothHeld,
        unset: ["storage.s3.region"],
      },
      {
        name: "a key option whose Credential the Vault does not hold",
        options: on(bucket),
        revealed: new Map([[CredentialName.make("bucket-id"), Redacted.make("AKID")]]),
        unset: ["storage.s3.secretAccessKey"],
      },
    ])("is off, naming $name", ({ options, revealed, unset }) => {
      expect(settingsOf(options, "/data", revealed)).toStrictEqual({
        _tag: "Off",
        unsetOptions: unset,
      });
    });

    it("is on with the bucket and its revealed keys once every option is set", () => {
      expect(settingsOf(on(bucket), "/data", bothHeld)).toMatchObject({
        _tag: "On",
        store: {
          _tag: "S3",
          accessKeyId: "AKID",
          bucket: "uploads",
          endpoint: "https://s3.example.com",
          region: "auto",
          secretAccessKey: secret,
        },
      });
    });

    it("keeps Uploads on disk, whatever the bucket options, when storage.type is disk", () => {
      expect(
        settingsOf(on({ ...bucket, "storage.type": "disk" }), "/data", new Map())
      ).toMatchObject({ _tag: "On", store: { _tag: "Disk", directory: "/data/uploads" } });
    });
  });
});
