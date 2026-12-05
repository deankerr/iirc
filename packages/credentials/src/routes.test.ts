import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Logger, Option, Redacted } from "effect";
import { HttpServer } from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiTest } from "effect/http-api";
import { KeyValueStore } from "effect/persistence";

import { CredentialsGroup } from "./contract.ts";
import { Credentials, layerCredentials } from "./credentials.ts";
import { credentialsHandlers } from "./routes.ts";

class Api extends HttpApi.make("test").add(CredentialsGroup) {}

const served = HttpApiBuilder.group(Api, "credentials", (handlers) =>
  credentialsHandlers.pipe(
    Effect.map((credentials) =>
      handlers
        .handle("list", credentials.list)
        .handle("set", credentials.set)
        .handle("forget", credentials.forget)
    )
  )
).pipe(
  Layer.provideMerge(layerCredentials),
  Layer.provide(Layer.merge(KeyValueStore.layerMemory, Logger.layer([]))),
  Layer.orDie,
  Layer.merge(HttpServer.layerServices)
);

describe("the credentials API", () => {
  it.effect("takes a value in, gives only names out, and forgets a name", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(Api, ["credentials"]);
      const credentials = yield* Credentials;

      yield* credentials.scope("camera", { secret: { description: "The camera's secret." } });

      yield* client.credentials.set({
        params: { name: "secret", scope: "camera" },
        payload: { value: Redacted.make("shh") },
      });
      yield* client.credentials.set({
        params: { name: "libera", scope: "networks" },
        payload: { value: Redacted.make("hunter2") },
      });

      const listed = yield* client.credentials.list();

      expect(listed).toStrictEqual({
        camera: {
          advertised: { secret: { description: "The camera's secret." } },
          held: ["secret"],
        },
        networks: { advertised: {}, held: ["libera"] },
      });
      const revealed = yield* credentials.reveal("camera", "secret");

      expect(revealed.pipe(Option.map(Redacted.value))).toStrictEqual(Option.some("shh"));

      yield* client.credentials.forget({ params: { name: "libera", scope: "networks" } });

      expect(Object.keys(yield* client.credentials.list())).toStrictEqual(["camera"]);
    }).pipe(Effect.provide(served))
  );
});
