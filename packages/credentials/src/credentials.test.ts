import { inspect } from "node:util";

import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Logger, Option, Queue, Redacted, References, Stream } from "effect";
import type { HashSet } from "effect";
import { KeyValueStore } from "effect/persistence";

import { Credentials, layerCredentials } from "./credentials.ts";

const secret = "s3cr3t-v4lue-ZXCV";

// No logger, so what the code under test logs is not printed over the test run.
const quiet = Logger.layer([]);

// One store for a whole test, so the Credentials built twice over it are a restart.
const stored = Layer.merge(KeyValueStore.layerMemory, quiet);

// The Credentials over a store of their own, with nothing in it.
const fresh = layerCredentials.pipe(Layer.provideMerge(stored));

const bucket = {
  "bucket.id": { description: "The bucket's access key ID." },
  "bucket.secret": { description: "The bucket's secret access key." },
};

const shown = (held: HashSet.HashSet<string>) => [...held].toSorted();

// A value revealed, as the text it holds.
const plain = Option.map(Redacted.value);

describe("the credentials", () => {
  it.effect("reveal a value to the scope it was given to, and to no other", () =>
    Effect.gen(function* () {
      const credentials = yield* Credentials;
      const camera = yield* credentials.scope("camera", bucket);

      yield* credentials.hold("camera", "bucket.secret", Redacted.make(secret));

      expect(plain(yield* camera.reveal("bucket.secret"))).toStrictEqual(Option.some(secret));
      expect(yield* camera.reveal("bucket.id")).toStrictEqual(Option.none());
      expect(yield* credentials.reveal("networks", "bucket.secret")).toStrictEqual(Option.none());
    }).pipe(Effect.provide(fresh))
  );

  it.effect("tell a module which of its names are held, as each is held or forgotten", () =>
    Effect.gen(function* () {
      const credentials = yield* Credentials;
      const camera = yield* credentials.scope("camera", bucket);
      const seen = yield* Queue.unbounded<readonly string[]>();

      yield* Effect.forkScoped(
        Stream.runForEach(camera.changes, (held) => Queue.offer(seen, shown(held)))
      );

      expect(yield* Queue.take(seen)).toStrictEqual([]);

      // Another scope's, a name the module does not use, and a new value under a held name
      // are no change to it.
      yield* credentials.hold("networks", "bucket.id", Redacted.make("elsewhere"));
      yield* credentials.hold("camera", "unused", Redacted.make("unused"));
      yield* credentials.hold("camera", "bucket.id", Redacted.make("one"));
      yield* credentials.hold("camera", "bucket.id", Redacted.make("two"));
      yield* credentials.hold("camera", "bucket.secret", Redacted.make(secret));
      yield* credentials.forget("camera", "bucket.id");
      yield* credentials.forget("camera", "bucket.id");

      expect([
        yield* Queue.take(seen),
        yield* Queue.take(seen),
        yield* Queue.take(seen),
      ]).toStrictEqual([["bucket.id"], ["bucket.id", "bucket.secret"], ["bucket.secret"]]);
      expect(shown(yield* camera.held)).toStrictEqual(["bucket.secret"]);
    }).pipe(Effect.provide(fresh))
  );

  it.effect("list every name held or used, by scope, and hold them across a restart", () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      yield* store.set("not a credential", "ignored");

      yield* Effect.gen(function* () {
        const credentials = yield* Credentials;

        yield* credentials.hold("networks", "libera", Redacted.make(secret));
        yield* credentials.hold("camera", "bucket.id", Redacted.make("AKID"));
        yield* credentials.hold("camera", "old", Redacted.make("left behind"));
        yield* credentials.forget("camera", "old");
      }).pipe(Effect.provide(layerCredentials));

      const again = yield* Effect.gen(function* () {
        const credentials = yield* Credentials;

        yield* credentials.scope("camera", bucket);

        return {
          listing: yield* credentials.listing,
          names: shown(yield* credentials.names("networks")),
          value: plain(yield* credentials.reveal("networks", "libera")),
        };
      }).pipe(Effect.provide(layerCredentials));

      expect(again).toStrictEqual({
        listing: {
          camera: { advertised: bucket, held: ["bucket.id"] },
          networks: { advertised: {}, held: ["libera"] },
        },
        names: ["libera"],
        value: Option.some(secret),
      });
    }).pipe(Effect.provide(stored))
  );

  it.effect("never show a value in a listing, a change, a log, or a rendering", () => {
    const lines: string[] = [];

    const capture = Logger.make<unknown, undefined>((options) => {
      lines.push(inspect(options, { depth: null }));
    });

    return Effect.gen(function* () {
      const credentials = yield* Credentials;
      const camera = yield* credentials.scope("camera", bucket);

      yield* credentials.hold("camera", "bucket.secret", Redacted.make(secret));

      const rendered = [
        credentials,
        camera,
        yield* credentials.listing,
        yield* camera.held,
        yield* camera.reveal("bucket.secret"),
        yield* Stream.runHead(camera.changes),
      ].flatMap((each) => [inspect(each, { depth: null, showHidden: true }), JSON.stringify(each)]);

      expect(rendered.join("\n")).not.toContain(secret);
      // The Logger saw the save, and so the check below is not empty.
      expect(lines.join("\n")).toContain("Saved credential");
      expect(lines.join("\n")).not.toContain(secret);
    }).pipe(
      Effect.provide(
        layerCredentials.pipe(
          Layer.provideMerge(Layer.merge(KeyValueStore.layerMemory, Logger.layer([capture])))
        )
      ),
      Effect.provideService(References.MinimumLogLevel, "All")
    );
  });
});
