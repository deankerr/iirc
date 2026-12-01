// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { TestClock } from "effect/testing";

import { listFixtures } from "./list-fixtures.ts";
import { readPage, readWindow } from "./list.ts";
import { standIn } from "./stand-in.ts";

describe(readPage, () => {
  // A Daemon that never answers would otherwise leave the view saying "loading…" for good.
  it.effect("fails once the Daemon has not answered for the read's window", () =>
    Effect.gen(function* () {
      const scene = listFixtures.find((one) => one.name === "loading")?.scene;

      if (scene === undefined) {
        throw new Error("no loading fixture");
      }

      const reading = yield* readPage(AtomRegistry.make(), {}).pipe(
        Effect.provide(Layer.fresh(standIn(scene).layer)),
        Effect.result,
        Effect.forkChild
      );

      yield* TestClock.adjust(readWindow);

      const read = yield* Fiber.join(reading);

      expect(read._tag === "Failure" ? read.failure : read).toStrictEqual({ _tag: "NotRead" });
    })
  );
});
