import { ownerDefaults } from "@iirc/api";
import { Input, Instant } from "@iirc/client";
import { Change, Journal, NetworkId } from "@iirc/runtime/journal";
import type { JournalRecord } from "@iirc/runtime/journal";
import { makeMemoryJournal } from "@iirc/runtime/testing";
import { Effect, Layer, Logger, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  OptionsChangedSince,
  OwnerConfiguration,
  foldOption,
  layerOwnerConfiguration,
  nothingSet,
  ownerInForceOf,
} from "./options.ts";
import { UiConfiguration, layerUiConfiguration } from "./ui.ts";

// No logger, so what the code under test logs is not printed over the test run.
const quiet = Logger.layer([]);

const set = (option: string, value: Schema.Json) => ({ _tag: "OptionSet", option, value }) as const;

const unset = (option: string) => ({ _tag: "OptionUnset", option }) as const;

const fold = (changes: readonly Change[]) => {
  let held = nothingSet;

  for (const [index, change] of changes.entries()) {
    held = foldOption(held, change, index + 1);
  }

  return ownerInForceOf(held);
};

describe("folding the options under away, storage, and uploads", () => {
  it("takes the latest Change of each option, and an unset back to its default or to none", () => {
    expect(
      fold([
        set("storage.s3.bucket", "first"),
        set("uploads.maxSize", 1024),
        set("storage.s3.bucket", "second"),
        set("storage.s3.accessKeyId", "bucket-key"),
        set("uploads.publicUrl", "https://files.example.com"),
        unset("uploads.maxSize"),
        unset("uploads.publicUrl"),
      ])
    ).toStrictEqual({
      options: {
        "storage.s3.accessKeyId": "bucket-key",
        "storage.s3.bucket": "second",
        "storage.type": "disk",
        "uploads.images.maxEdge": 2560,
        "uploads.images.process": true,
        "uploads.maxSize": 100_000_000,
      },
      sequence: 7,
    });
  });

  it("passes over the Upload Changes an older Journal holds, though they still decode", () => {
    const id = "a".repeat(16);

    const older = [
      {
        _tag: "Uploaded",
        at: 1,
        hash: "0".repeat(64),
        id,
        safeName: "a.png",
        size: 10,
        type: "image/png",
      },
      { _tag: "Renamed", at: 2, id, name: "b", safeName: "b.png" },
      { _tag: "Deleted", at: 3, id, why: "owner" },
    ].map((change) => Schema.decodeUnknownSync(Change)(change));

    expect(fold([set("uploads.maxSize", 2048), ...older])).toStrictEqual({
      options: { ...ownerDefaults, "uploads.maxSize": 2048 },
      sequence: 1,
    });
  });

  it("changes no option for a Change it cannot read, though its sequence is the last", () => {
    expect(
      fold([
        set("uploads.maxSize", 2048),
        set("uploads.maxSize", 0),
        set("uploads.maxSize", 1.5),
        set("uploads.publicUrl", "ftp://files.example.com"),
        set("storage.s3.bucket", "Not A Bucket"),
        set("storage.s3.colour", "blue"),
        unset("nope"),
      ])
    ).toStrictEqual({
      options: { ...ownerDefaults, "uploads.maxSize": 2048 },
      sequence: 7,
    });
  });
});

describe("the options under away, storage, and uploads, kept", () => {
  it("replays a Journal holding previews.maxTotal and uploads.maxTotal, options this Daemon no longer has", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const journal = yield* makeMemoryJournal;

        yield* journal.append({ _tag: "Change", change: set("previews.maxTotal", 2048) });
        yield* journal.append({ _tag: "Change", change: set("uploads.maxTotal", 4096) });
        yield* journal.append({ _tag: "Change", change: set("uploads.maxSize", 1024) });
        yield* journal.append({ _tag: "Change", change: unset("previews.maxTotal") });

        return yield* OwnerConfiguration.use((options) => options.inForce).pipe(
          Effect.provide(
            layerOwnerConfiguration.pipe(Layer.provide(Layer.succeed(Journal, journal)))
          )
        );
      }).pipe(Effect.provide(quiet))
    );

    expect(result).toStrictEqual({
      options: { ...ownerDefaults, "uploads.maxSize": 1024 },
      sequence: 4,
    });
  });

  it("folds them again from the Journal on a restart, past every Network's Entries and the ui options", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const journal = yield* makeMemoryJournal;

        const both = Layer.merge(layerOwnerConfiguration, layerUiConfiguration).pipe(
          Layer.provide(Layer.succeed(Journal, journal))
        );

        const retry: JournalRecord = {
          _tag: "Input",
          input: Input.cases.Retry.make({ at: Instant.make(1) }),
          network: NetworkId.make("libera"),
        };

        const first = yield* Effect.gen(function* () {
          const options = yield* OwnerConfiguration;
          const ui = yield* UiConfiguration;

          yield* options.change(set("storage.s3.bucket", "uploads"), 0);
          yield* journal.append(retry);
          yield* ui.change({ _tag: "UiSet", option: "time", value: "none" }, 0);
          yield* options.change(set("storage.s3.secretAccessKey", "bucket-secret"), 1);
          const stale = yield* options.change(unset("storage.s3.bucket"), 1).pipe(Effect.flip);

          const uiStale = yield* ui
            .change({ _tag: "UiUnset", option: "time" }, 4)
            .pipe(Effect.flip);

          return {
            credentials: yield* options.credentialsNamed,
            inForce: yield* options.inForce,
            stale,
            uiStale: uiStale._tag,
          };
        }).pipe(Effect.provide(both));

        const again = yield* OwnerConfiguration.use((options) => options.inForce).pipe(
          Effect.provide(both)
        );

        return { again, first };
      }).pipe(Effect.provide(quiet))
    );

    const inForce = {
      options: {
        "storage.s3.bucket": "uploads",
        "storage.s3.secretAccessKey": "bucket-secret",
        ...ownerDefaults,
      },
      sequence: 4,
    };

    expect(result).toStrictEqual({
      again: inForce,
      first: {
        credentials: new Set(["bucket-secret"]),
        inForce,
        stale: new OptionsChangedSince({ sequence: 4 }),
        uiStale: "UiChangedSince",
      },
    });
  });
});
