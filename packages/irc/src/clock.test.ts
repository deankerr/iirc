import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { Instant } from "./client/index.ts";
import { now, sleepUntil } from "./clock.ts";

describe("the Clock", () => {
  it.effect("wakes at an instant, and not before", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1000);
      const sleeping = yield* Effect.forkChild(sleepUntil(Instant.make(61_000)));

      yield* TestClock.adjust(59_999);
      const early = sleeping.pollUnsafe();

      yield* TestClock.adjust(1);
      yield* Fiber.join(sleeping);

      expect({ at: yield* now, early: early === undefined }).toStrictEqual({
        at: 61_000,
        early: true,
      });
    })
  );

  it.effect("returns at once for an instant already past", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(5000);
      yield* sleepUntil(Instant.make(1000));

      expect(yield* now).toBe(5000);
    })
  );
});
