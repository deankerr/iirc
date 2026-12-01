/** Traces: sent to the collector `telemetry.otlp.endpoint` names while it is set, and only then. */
import { describe, expect, it } from "@effect/vitest";
import { Journal } from "@iirc/runtime/journal";
import { makeMemoryJournal } from "@iirc/runtime/testing";
import { Effect, Layer, Logger, Queue, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { OwnerConfiguration, layerOwnerConfiguration } from "./options.ts";
import { Tail, layerTail } from "./tail.ts";
import { layerTraceExport, layerTracer } from "./telemetry.ts";

const endpoint = "http://collector.test:4318";

/** What reached the stand-in collector: each request's address and body. */
interface Sent {
  readonly url: string;
  readonly body: string;
}

/**
 * Waits for the Tail to say a message, from its first line.
 * @param message - The message.
 * @returns The effect.
 */
const logged = (message: string) =>
  Tail.use((tail) =>
    tail.follow().pipe(
      Stream.filter((line) => line.message === message),
      Stream.runHead
    )
  );

/**
 * A span that ends at once.
 * @param name - Its name.
 * @returns The effect.
 */
const span = (name: string) => Effect.void.pipe(Effect.withSpan(name));

describe("exporting traces", () => {
  it.effect("sends the spans made while the option is set, and none made while it is unset", () =>
    Effect.gen(function* () {
      const sent = yield* Queue.unbounded<Sent>();

      const collector = HttpClient.make((request) =>
        Effect.sync(() => {
          const { body } = request;

          Queue.offerUnsafe(sent, {
            body: body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "",
            url: request.url,
          });

          return HttpClientResponse.fromWeb(request, new Response("{}"));
        })
      );

      const journal = yield* makeMemoryJournal;
      const owner = layerOwnerConfiguration.pipe(Layer.provide(Layer.succeed(Journal, journal)));

      const daemon = layerTraceExport("0.0.0").pipe(
        Layer.provideMerge(owner),
        Layer.provideMerge(layerTracer),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, collector))
      );

      const first = yield* Effect.scoped(
        Effect.gen(function* () {
          const options = yield* OwnerConfiguration;
          yield* span("while unset");

          yield* options.change(
            { _tag: "OptionSet", option: "telemetry.otlp.endpoint", value: endpoint },
            undefined
          );
          yield* logged("Exporting traces");
          yield* span("while set");

          // Unset, the exporter is removed and sends what it holds as it goes.
          yield* options.change(
            { _tag: "OptionUnset", option: "telemetry.otlp.endpoint" },
            undefined
          );

          const one = yield* Queue.take(sent);

          yield* span("after unset");

          return one;
        }).pipe(
          Effect.provide(
            daemon.pipe(
              Layer.provideMerge(Layer.unwrap(Tail.useSync((tail) => Logger.layer([tail.logger])))),
              Layer.provideMerge(layerTail("0.0.0"))
            )
          )
        )
      );

      expect(first.url).toBe(`${endpoint}/v1/traces`);
      expect(JSON.parse(first.body)).toMatchObject({
        resourceSpans: [{ scopeSpans: [{ spans: [{ name: "while set" }] }] }],
      });

      // Nothing more was sent, though the Daemon has stopped and every span has ended.
      expect(yield* Queue.size(sent)).toBe(0);
    })
  );
});
