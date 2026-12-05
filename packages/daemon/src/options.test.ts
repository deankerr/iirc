import { ownerDefaults } from "@iirc/api";
import { Input, Instant } from "@iirc/client";
import { Journal, NetworkId } from "@iirc/runtime/journal";
import type { Change, JournalRecord } from "@iirc/runtime/journal";
import { makeMemoryJournal } from "@iirc/runtime/testing";
import { Effect, Layer, Logger } from "effect";
import type { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  OptionsChangedSince,
  OwnerConfiguration,
  foldOption,
  layerOwnerConfiguration,
  nothingSet,
  ownerInForceOf,
} from "./options.ts";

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

describe("folding the options under away and telemetry", () => {
  it("takes the latest Change of each option, and an unset back to its default or to none", () => {
    expect(
      fold([
        set("away.message", "first"),
        set("away.after", 30),
        set("away.message", "second"),
        set("telemetry.otlp.endpoint", "http://127.0.0.1:4318"),
        unset("away.after"),
        unset("telemetry.otlp.endpoint"),
      ])
    ).toStrictEqual({
      options: { "away.message": "second" },
      sequence: 6,
    });
  });

  it("changes no option for a Change it cannot read, though its sequence is the last", () => {
    expect(
      fold([
        set("away.after", 30),
        set("away.after", 0),
        set("away.after", 1.5),
        set("telemetry.otlp.endpoint", "ftp://collector.example.com"),
        set("away.message", ""),
        set("away.colour", "blue"),
        unset("nope"),
      ])
    ).toStrictEqual({
      options: { ...ownerDefaults, "away.after": 30 },
      sequence: 7,
    });
  });
});

describe("the options under away and telemetry, kept", () => {
  it("folds them again from the Journal on a restart, past every Network's Entries and a Change it does not fold", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const journal = yield* makeMemoryJournal;

        const owner = layerOwnerConfiguration.pipe(Layer.provide(Layer.succeed(Journal, journal)));

        const retry: JournalRecord = {
          _tag: "Input",
          input: Input.cases.Retry.make({ at: Instant.make(1) }),
          network: NetworkId.make("libera"),
        };

        const first = yield* Effect.gen(function* () {
          const options = yield* OwnerConfiguration;

          yield* options.change(set("away.message", "Gone"), 0);
          yield* journal.append(retry);
          yield* journal.append({
            _tag: "Change",
            change: {
              _tag: "TimelineRead",
              network: NetworkId.make("libera"),
              read: Instant.make(1),
              timeline: "one",
            },
          });
          yield* options.change(set("away.after", 30), 1);
          const stale = yield* options.change(unset("away.message"), 1).pipe(Effect.flip);

          return { inForce: yield* options.inForce, stale };
        }).pipe(Effect.provide(owner));

        const again = yield* OwnerConfiguration.use((options) => options.inForce).pipe(
          Effect.provide(owner)
        );

        return { again, first };
      }).pipe(Effect.provide(quiet))
    );

    const inForce = {
      options: { "away.after": 30, "away.message": "Gone", ...ownerDefaults },
      sequence: 4,
    };

    expect(result).toStrictEqual({
      again: inForce,
      first: { inForce, stale: new OptionsChangedSince({ sequence: 4 }) },
    });
  });
});
