/** Traces: sent to the collector `telemetry.otlp.endpoint` names while it is set, and only then. */
import { describe, expect, it } from "@effect/vitest";
import { Journal } from "@iirc/runtime/journal";
import { makeMemoryJournal } from "@iirc/runtime/testing";
import { Effect, Latch, Layer, Logger, Queue, Schema, Stream } from "effect";
import type { Scope } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { OwnerConfiguration, layerOwnerConfiguration } from "./options.ts";
import { Tail, layerTail } from "./tail.ts";
import { layerTraceExport, layerTracer } from "./telemetry.ts";

const endpoint = "http://collector.test:4318";

/** What reached a stand-in collector: each request's address and the spans it named. */
interface Sent {
  readonly url: string;
  readonly spans: readonly string[];
}

/** The part of an OTLP/JSON body of traces that names its spans. */
const TracesBody = Schema.fromJsonString(
  Schema.Struct({
    resourceSpans: Schema.Array(
      Schema.Struct({
        scopeSpans: Schema.Array(
          Schema.Struct({ spans: Schema.Array(Schema.Struct({ name: Schema.String })) })
        ),
      })
    ),
  })
);

/**
 * The names of the spans an OTLP/JSON body holds.
 * @param body - The body.
 * @returns The names.
 */
const spanNames = (body: string): readonly string[] =>
  Schema.decodeSync(TracesBody)(body).resourceSpans.flatMap(({ scopeSpans }) =>
    scopeSpans.flatMap(({ spans }) => spans.map(({ name }) => name))
  );

/**
 * Stand-in collectors, which put what they are sent on a queue, each once `before` lets it.
 * @param sent - Where what they are sent goes.
 * @param before - What a request to an address waits for first.
 * @returns The HTTP client.
 */
const collectors = (
  sent: Queue.Queue<Sent>,
  before: (url: string) => Effect.Effect<void> = () => Effect.void
) =>
  HttpClient.make((request) =>
    Effect.gen(function* () {
      yield* before(request.url);

      const { body } = request;

      Queue.offerUnsafe(sent, {
        spans: body._tag === "Uint8Array" ? spanNames(new TextDecoder().decode(body.body)) : [],
        url: request.url,
      });

      return HttpClientResponse.fromWeb(request, new Response("{}"));
    })
  );

/**
 * Runs `body` in a Daemon that exports traces with `collector`, with the options in a
 * Journal of its own, and its lines kept in a Tail. The Daemon stops as `body` ends.
 * @param collector - The HTTP client the exporters send with.
 * @param body - What to run.
 * @returns The effect.
 */
const inDaemon = <A>(
  collector: HttpClient.HttpClient,
  body: Effect.Effect<A, never, OwnerConfiguration | Tail | Scope.Scope>
) =>
  Effect.gen(function* () {
    const journal = yield* makeMemoryJournal;

    return yield* Effect.scoped(body).pipe(
      Effect.provide(
        layerTraceExport("0.0.0").pipe(
          Layer.provideMerge(
            layerOwnerConfiguration.pipe(Layer.provide(Layer.succeed(Journal, journal)))
          ),
          Layer.provideMerge(layerTracer),
          Layer.provide(Layer.succeed(HttpClient.HttpClient, collector)),
          Layer.provideMerge(Layer.unwrap(Tail.useSync((tail) => Logger.layer([tail.logger])))),
          Layer.provideMerge(layerTail("0.0.0"))
        )
      )
    );
  });

/**
 * Sets `telemetry.otlp.endpoint`, or unsets it.
 * @param value - The address, or none.
 * @returns The effect.
 */
const setEndpoint = (value: string | undefined) =>
  OwnerConfiguration.use((options) =>
    options.change(
      value === undefined
        ? { _tag: "OptionUnset", option: "telemetry.otlp.endpoint" }
        : { _tag: "OptionSet", option: "telemetry.otlp.endpoint", value },
      undefined
    )
  ).pipe(Effect.orDie);

/**
 * Waits for the Tail to say that traces go to an address.
 * @param to - The address.
 * @returns The effect.
 */
const exporting = (to: string) =>
  Tail.use((tail) =>
    tail.follow().pipe(
      Stream.filter(
        (line) => line.message === "Exporting traces" && line.annotations.endpoint === to
      ),
      Stream.runHead
    )
  );

/** Waits for the Tail to say that traces go nowhere. */
const stopped = Tail.use((tail) =>
  tail.follow().pipe(
    Stream.filter((line) => line.message === "Stopped exporting traces"),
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

      const first = yield* inDaemon(
        collectors(sent),
        Effect.gen(function* () {
          yield* span("while unset");
          yield* setEndpoint(endpoint);
          yield* exporting(endpoint);
          yield* span("while set");

          // Unset, the exporter is removed and sends what it holds as it goes.
          yield* setEndpoint(undefined);

          const one = yield* Queue.take(sent);

          yield* span("after unset");

          return one;
        })
      );

      expect(first).toStrictEqual({ spans: ["while set"], url: `${endpoint}/v1/traces` });

      // Nothing more was sent, though the Daemon has stopped and every span has ended.
      expect(yield* Queue.size(sent)).toBe(0);
    })
  );

  it.effect(
    "loses no span, and sends none after an unset, while the collector before is still being sent to",
    () =>
      Effect.gen(function* () {
        const sent = yield* Queue.unbounded<Sent>();
        const answered = yield* Latch.make();
        const before = "http://before.test:4318";
        const after = "http://after.test:4318";

        const both = yield* inDaemon(
          // The collector before answers only when let.
          collectors(sent, (url) => (url.startsWith(before) ? answered.await : Effect.void)),
          Effect.gen(function* () {
            yield* setEndpoint(before);
            yield* exporting(before);
            yield* span("to the one before");

            yield* setEndpoint(after);
            yield* exporting(after);
            yield* span("while the one before sends");

            // Unset before the one before answers, as later changes wait for no collector.
            yield* setEndpoint(undefined);
            yield* stopped;
            yield* span("after unset");
            yield* answered.open;

            return [yield* Queue.take(sent), yield* Queue.take(sent)];
          })
        );

        // Each collector is sent its own spans, in whichever order they answer.
        expect(both.toSorted((one, other) => one.url.localeCompare(other.url))).toStrictEqual([
          { spans: ["while the one before sends"], url: `${after}/v1/traces` },
          { spans: ["to the one before"], url: `${before}/v1/traces` },
        ]);
      })
  );
});
