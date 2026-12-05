import { describe, expect, it } from "@effect/vitest";
import { Credentials, layerCredentials } from "@iirc/credentials";
import { ModuleData, layerModuleData } from "@iirc/module-data";
import { Duration, Effect, Layer, Logger, Option, Queue, Redacted, Stream, Struct } from "effect";
import { KeyValueStore } from "effect/persistence";

import { layerUploadSettings, settingsOf } from "./option-settings.ts";
import type { UploadsOptions } from "./options.ts";
import { UploadSettings } from "./settings.ts";

// What the options are while nothing is set.
const unset: UploadsOptions = {
  "images.maxEdge": 2560,
  "images.process": true,
  maxSize: 100_000_000,
  "storage.type": "disk",
};

const on = (changes: Partial<UploadsOptions>): UploadsOptions => ({
  ...unset,
  publicUrl: "https://files.example.com",
  ...changes,
});

describe("the uploads settings the options give", () => {
  it("is off, naming the public URL, until it is set, whatever else is", () => {
    expect(
      settingsOf(
        { ...unset, expireAfter: 7, listen: "127.0.0.1:7668", maxSize: 5 },
        "/data/uploads",
        {}
      )
    ).toStrictEqual({ _tag: "Off", unsetCredentials: [], unsetOptions: ["publicUrl"] });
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
        expireAfter: 30,
        "images.maxEdge": 1024,
        "images.process": false,
        listen: "[::1]:7668",
        maxSize: 2048,
      }),
    },
  ])("is on, and $name", ({ expected, options }) => {
    expect(settingsOf(options, "/data/uploads", {})).toStrictEqual({
      ...expected,
      _tag: "On",
      publicUrl: "https://files.example.com",
      store: { _tag: "Disk", directory: "/data/uploads" },
    });
  });

  describe("with storage.type set to s3", () => {
    const bucket = {
      "storage.s3.bucket": "uploads",
      "storage.s3.endpoint": "https://s3.example.com",
      "storage.s3.region": "auto",
      "storage.type": "s3",
    } as const;

    const secret = Redacted.make("shh");

    const bothHeld = {
      "storage.s3.accessKeyId": Redacted.make("AKID"),
      "storage.s3.secretAccessKey": secret,
    };

    it.each([
      {
        name: "every bucket option, both keys and the public URL while none is set",
        options: { ...unset, "storage.type": "s3" as const },
        revealed: {},
        unsetCredentials: ["storage.s3.accessKeyId", "storage.s3.secretAccessKey"],
        unsetOptions: [
          "storage.s3.bucket",
          "storage.s3.endpoint",
          "storage.s3.region",
          "publicUrl",
        ],
      },
      {
        name: "the one bucket option not set",
        options: on(Struct.omit(bucket, ["storage.s3.region"])),
        revealed: bothHeld,
        unsetCredentials: [],
        unsetOptions: ["storage.s3.region"],
      },
      {
        name: "the one key not held",
        options: on(bucket),
        revealed: Struct.omit(bothHeld, ["storage.s3.secretAccessKey"]),
        unsetCredentials: ["storage.s3.secretAccessKey"],
        unsetOptions: [],
      },
    ])("is off, naming $name", ({ options, revealed, unsetCredentials, unsetOptions }) => {
      expect(settingsOf(options, "/data/uploads", revealed)).toStrictEqual({
        _tag: "Off",
        unsetCredentials,
        unsetOptions,
      });
    });

    it("is on with the bucket and its keys once every option is set and both keys are held", () => {
      expect(settingsOf(on(bucket), "/data/uploads", bothHeld)).toMatchObject({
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
        settingsOf(on({ ...bucket, "storage.type": "disk" }), "/data/uploads", bothHeld)
      ).toMatchObject({ _tag: "On", store: { _tag: "Disk", directory: "/data/uploads" } });
    });
  });
});

describe("the uploads settings over module data and the credentials", () => {
  // Each over a store of its own with nothing in it, as the two are kept apart.
  const settings = layerUploadSettings("/data/uploads").pipe(
    Layer.provideMerge(layerModuleData.pipe(Layer.provide(KeyValueStore.layerMemory))),
    Layer.provideMerge(
      layerCredentials.pipe(Layer.provide(Layer.fresh(KeyValueStore.layerMemory)))
    ),
    // No logger, so what the code under test logs is not printed over the test run.
    Layer.provide(Logger.layer([]))
  );

  it.effect("follow each option set in the scope uploads, and nothing set anywhere else", () =>
    Effect.gen(function* () {
      const data = yield* ModuleData;
      const uploads = yield* UploadSettings;
      const seen = yield* Queue.unbounded<string>();

      yield* Effect.forkScoped(
        Stream.runForEach(uploads.changes, (one) =>
          Queue.offer(seen, one._tag === "On" ? `on ${one.maxSize}` : "off")
        )
      );

      expect(yield* Queue.take(seen)).toBe("off");

      yield* data.set("web.phone", "publicUrl", "https://elsewhere.example");
      yield* data.set("uploads", "publicUrl", "HTTPS://Files.Example.com/");
      yield* data.set("uploads", "maxSize", 5);

      expect([yield* Queue.take(seen), yield* Queue.take(seen)]).toStrictEqual([
        "on 100000000",
        "on 5",
      ]);
      expect(yield* uploads.current).toMatchObject({ publicUrl: "https://files.example.com" });
    }).pipe(Effect.provide(settings))
  );

  it.effect("turn on as the last of the bucket's keys is held, and off as one is forgotten", () =>
    Effect.gen(function* () {
      const data = yield* ModuleData;
      const credentials = yield* Credentials;
      const uploads = yield* UploadSettings;

      yield* data.set("uploads", "publicUrl", "https://files.example.com");
      yield* data.set("uploads", "storage.type", "s3");
      yield* data.set("uploads", "storage.s3.bucket", "uploads");
      yield* data.set("uploads", "storage.s3.endpoint", "https://s3.example.com");
      yield* data.set("uploads", "storage.s3.region", "auto");
      // A Credential of the same name in another scope is not the bucket's.
      yield* credentials.hold("networks", "storage.s3.secretAccessKey", Redacted.make("other"));
      yield* credentials.hold("uploads", "storage.s3.accessKeyId", Redacted.make("AKID"));

      const seen = yield* Queue.unbounded<string>();

      yield* Effect.forkScoped(
        Stream.runForEach(uploads.changes, (one) =>
          Queue.offer(
            seen,
            one._tag === "On" ? `on ${one.store._tag}` : `off ${one.unsetCredentials.join(" ")}`
          )
        )
      );

      expect(yield* Queue.take(seen)).toBe("off storage.s3.secretAccessKey");

      yield* credentials.hold("uploads", "storage.s3.secretAccessKey", Redacted.make("shh"));

      expect(yield* Queue.take(seen)).toBe("on S3");
      expect(yield* uploads.current).toMatchObject({
        store: { accessKeyId: "AKID", secretAccessKey: Redacted.make("shh") },
      });

      yield* credentials.forget("uploads", "storage.s3.accessKeyId");

      expect(yield* Queue.take(seen)).toBe("off storage.s3.accessKeyId");
    }).pipe(Effect.provide(settings))
  );
});
