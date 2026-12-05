import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpServer } from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiTest } from "effect/http-api";
import { KeyValueStore } from "effect/persistence";

import { ModuleDataGroup } from "./contract.ts";
import { ModuleData, layerModuleData } from "./module-data.ts";
import { moduleDataHandlers } from "./routes.ts";

class Api extends HttpApi.make("test").add(ModuleDataGroup) {}

const Camera = Schema.Struct({
  quality: Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
    default: 80,
    description: "How hard a picture is squeezed.",
  }),
});

const served = HttpApiBuilder.group(Api, "data", (handlers) =>
  moduleDataHandlers.pipe(
    Effect.map((data) =>
      handlers
        .handle("all", data.all)
        .handle("schemas", data.schemas)
        .handle("scope", data.scope)
        .handle("set", data.set)
        .handle("unset", data.unset)
    )
  )
).pipe(
  Layer.provideMerge(layerModuleData),
  Layer.provide(KeyValueStore.layerMemory),
  Layer.orDie,
  Layer.merge(HttpServer.layerServices)
);

describe("the module data API", () => {
  it.effect("sets and unsets a key, read back by its scope and with every other", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(Api, ["data"]);

      yield* client.data.set({ params: { key: "sidebar", scope: "web.phone" }, payload: [1, 2] });
      yield* client.data.set({ params: { key: "quality", scope: "camera" }, payload: 55 });

      expect(yield* client.data.scope({ params: { scope: "camera" } })).toStrictEqual({
        quality: 55,
      });

      yield* client.data.unset({ params: { key: "quality", scope: "camera" } });

      expect(yield* client.data.all()).toStrictEqual({ "web.phone": { sidebar: [1, 2] } });
    }).pipe(Effect.provide(served))
  );

  it.effect("says what an advertised scope reads, and refuses a value it would not", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(Api, ["data"]);
      const data = yield* ModuleData;

      yield* data.scope("camera", Camera);

      expect(yield* client.data.schemas()).toMatchObject({
        camera: {
          quality: {
            default: Option.some(80),
            description: Option.some("How hard a picture is squeezed."),
            schema: { schema: { maximum: 100, minimum: 1, type: "integer" } },
          },
        },
      });

      const refused = yield* Effect.flip(
        client.data.set({ params: { key: "quality", scope: "camera" }, payload: 0 })
      );

      expect(refused).toMatchObject({ _tag: "ValueRefused", key: "quality", scope: "camera" });
    }).pipe(Effect.provide(served))
  );
});
