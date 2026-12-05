import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Logger, Queue, Schema, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";

import { ValueRefused } from "./contract.ts";
import { ModuleData, layerModuleData } from "./module-data.ts";

// No logger, so what the code under test logs is not printed over the test run.
const quiet = Logger.layer([]);

// One store for a whole test, so module data built twice over it is a restart.
const stored = Layer.merge(KeyValueStore.layerMemory, quiet);

// Module data over a store of its own, with nothing in it.
const fresh = layerModuleData.pipe(Layer.provideMerge(stored));

const Camera = Schema.Struct({
  label: Schema.optionalKey(Schema.Trim.check(Schema.isNonEmpty())),
  quality: Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
    default: 80,
    description: "How hard a picture is squeezed.",
  }),
});

// Every value a scope's changes give, as it arrives, for a test to take one at a time.
const following = <A>(changes: Stream.Stream<A>) =>
  Effect.gen(function* () {
    const seen = yield* Queue.unbounded<A>();

    yield* Effect.forkScoped(Stream.runForEach(changes, (one) => Queue.offer(seen, one)));

    return seen;
  });

describe("module data", () => {
  it.effect("gives a scope what each key starts as, and leaves an optional one absent", () =>
    Effect.gen(function* () {
      const data = yield* ModuleData;
      const camera = yield* data.scope("camera", Camera);

      expect(yield* camera.current).toStrictEqual({ refused: [], value: { quality: 80 } });
      expect(yield* data.all).toStrictEqual({});
    }).pipe(Effect.provide(fresh))
  );

  it.effect("gives a module each key set, as a change, and an unset one back as it started", () =>
    Effect.gen(function* () {
      const data = yield* ModuleData;
      const camera = yield* data.scope("camera", Camera);
      const seen = yield* following(camera.changes);

      expect(yield* Queue.take(seen)).toStrictEqual({ refused: [], value: { quality: 80 } });

      yield* data.set("camera", "quality", 55);

      expect(yield* Queue.take(seen)).toStrictEqual({ refused: [], value: { quality: 55 } });
      expect(yield* camera.current).toStrictEqual({ refused: [], value: { quality: 55 } });

      yield* data.unset("camera", "quality");

      expect(yield* Queue.take(seen)).toStrictEqual({ refused: [], value: { quality: 80 } });
    }).pipe(Effect.provide(fresh))
  );

  it.effect("tells a module nothing of another scope, or of a value it reads as the same", () =>
    Effect.gen(function* () {
      const data = yield* ModuleData;
      const camera = yield* data.scope("camera", Camera);
      const seen = yield* following(camera.changes);

      yield* Queue.take(seen);
      yield* data.set("web.phone", "quality", 1);
      yield* data.set("camera", "quality", 80);
      yield* data.set("camera", "unread", { by: "nobody" });
      yield* data.set("camera", "quality", 30);

      // The next change the module hears of is the last one made.
      expect(yield* Queue.take(seen)).toStrictEqual({ refused: [], value: { quality: 30 } });
    }).pipe(Effect.provide(fresh))
  );

  it.effect("refuses a value an advertised key does not take, and stores nothing", () =>
    Effect.gen(function* () {
      const data = yield* ModuleData;
      const camera = yield* data.scope("camera", Camera);

      expect(yield* Effect.flip(data.set("camera", "quality", 101))).toBeInstanceOf(ValueRefused);
      expect(yield* data.all).toStrictEqual({});
      expect(yield* camera.current).toStrictEqual({ refused: [], value: { quality: 80 } });
    }).pipe(Effect.provide(fresh))
  );

  it.effect("stores an advertised value as its Schema writes it", () =>
    Effect.gen(function* () {
      const data = yield* ModuleData;

      yield* data.scope("camera", Camera);
      yield* data.set("camera", "label", "  front door ");

      expect(yield* data.held("camera")).toStrictEqual({ label: "front door" });
    }).pipe(Effect.provide(fresh))
  );

  it.effect("keeps what nobody advertises, as given, across a restart", () =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const data = yield* ModuleData;

        yield* data.set("web.phone", "sidebar", { width: 240 });
        yield* data.set("camera", "quality", "not yet read by anyone");
      }).pipe(Effect.provide(layerModuleData));

      const all = yield* Effect.gen(function* () {
        const data = yield* ModuleData;

        return yield* data.all;
      }).pipe(Effect.provide(layerModuleData));

      expect(all).toStrictEqual({
        camera: { quality: "not yet read by anyone" },
        "web.phone": { sidebar: { width: 240 } },
      });
    }).pipe(Effect.provide(stored))
  );

  it.effect("reads a stored value its key refuses as unset, names it, and leaves it stored", () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      yield* store.set("camera/quality", JSON.stringify("high"));
      yield* store.set("camera/label", JSON.stringify("front door"));
      yield* store.set("camera/torn", "{");
      yield* store.set("notes", JSON.stringify("not module data"));

      const read = yield* Effect.gen(function* () {
        const data = yield* ModuleData;
        const camera = yield* data.scope("camera", Camera);

        return { all: yield* data.all, camera: yield* camera.current };
      }).pipe(Effect.provide(layerModuleData));

      expect(read.camera).toStrictEqual({
        refused: ["quality"],
        value: { label: "front door", quality: 80 },
      });
      expect(read.all).toStrictEqual({ camera: { label: "front door", quality: "high" } });
      expect(yield* store.get("camera/torn")).toBe("{");
    }).pipe(Effect.provide(stored))
  );

  it.effect("will not advertise a key that is neither optional nor starts as anything", () =>
    Effect.gen(function* () {
      const data = yield* ModuleData;
      const exit = yield* Effect.exit(data.scope("camera", Schema.Struct({ quality: Schema.Int })));

      expect(exit._tag).toBe("Failure");
    }).pipe(Effect.provide(fresh))
  );
});
