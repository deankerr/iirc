/**
 * Traces sent to a collector: while `telemetry.otlp.endpoint` is set, every span the Daemon
 * ends is exported by Effect's OTLP tracer to that address, and while it is unset no
 * exporter exists and nothing is sent. The option is followed as it changes, with no
 * restart.
 *
 * @packageDocumentation
 */
import { Context, Effect, Exit, FiberSet, Layer, MutableRef, Scope, Stream, Tracer } from "effect";
import { OtlpSerialization, OtlpTracer } from "effect/observability";

import { OwnerConfiguration } from "./options.ts";

/** The Tracer each span is made by now: Effect's own, or an exporter's while one is installed. */
class TracerInForce extends Context.Service<TracerInForce, MutableRef.MutableRef<Tracer.Tracer>>()(
  "@iirc/daemon/TracerInForce"
) {}

/**
 * The Daemon's Tracer, which makes each span with the Tracer in force as the span starts.
 * Effect reads a fiber's Tracer from its context, which is fixed once a Layer is built, so
 * an exporter installed later, when the option is set, is reached through this one.
 */
export const layerTracer = Layer.effectContext(
  Effect.sync(() => {
    const inForce = MutableRef.make(Tracer.nativeTracer);

    const tracer = Tracer.make({
      span: (options) => MutableRef.get(inForce).span(options),
    });

    return Context.make(TracerInForce, inForce).pipe(Context.add(Tracer.Tracer, tracer));
  })
);

/**
 * An exporter to an endpoint, for as long as the Scope lives: as the Scope closes, what it
 * holds is sent.
 * @param endpoint - The collector's OTLP/HTTP address, to which `/v1/traces` is added.
 * @param version - The Daemon's version, which the traces name.
 * @returns Its Tracer, in a Scope.
 */
const exporter = Effect.fnUntraced(function* (endpoint: string, version: string) {
  const built = yield* Layer.build(
    OtlpTracer.layer({
      resource: { serviceName: "iirc", serviceVersion: version },
      url: `${endpoint}/v1/traces`,
    }).pipe(Layer.provide(OtlpSerialization.layerJson))
  );

  return Context.get(built, Tracer.Tracer);
});

/**
 * Follows `telemetry.otlp.endpoint`: an exporter to each address it is set to, and none
 * while it is unset. A new exporter takes the spans before the one it replaces is closed,
 * so no span is made by an exporter that is sending what it holds for the last time, and
 * that one sends it beside the follower, so a slow collector holds up no later change.
 * @param version - The Daemon's version, which the traces name.
 * @returns The Layer, which follows the option for as long as it lives.
 */
export const layerTraceExport = (version: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const owner = yield* OwnerConfiguration;
      const inForce = yield* TracerInForce;

      // The exporters replaced, each sending what it holds for the last time.
      const retiring = yield* FiberSet.make();

      // What the exporter in force lives in, which closing it closes.
      let generation = yield* Scope.make();

      const follow = (endpoint: string | undefined) =>
        Effect.gen(function* () {
          const next = yield* Scope.make();

          const tracer =
            endpoint === undefined
              ? Tracer.nativeTracer
              : yield* exporter(endpoint, version).pipe(Scope.provide(next));

          const before = generation;
          const replaced = MutableRef.get(inForce);

          generation = next;
          MutableRef.set(inForce, tracer);

          if (endpoint !== undefined) {
            yield* Effect.logInfo("Exporting traces").pipe(Effect.annotateLogs({ endpoint }));
          } else if (replaced !== Tracer.nativeTracer) {
            yield* Effect.logInfo("Stopped exporting traces");
          }

          yield* FiberSet.run(retiring, Scope.close(before, Exit.void));
        }).pipe(Effect.uninterruptible);

      // As the Daemon stops, the last exporter is closed, and every one closing is waited
      // for, before the fibers left are interrupted.
      yield* Effect.addFinalizer(() =>
        Effect.suspend(() => {
          MutableRef.set(inForce, Tracer.nativeTracer);

          return Scope.close(generation, Exit.void).pipe(
            Effect.andThen(FiberSet.awaitEmpty(retiring))
          );
        })
      );

      yield* owner.changes.pipe(
        Stream.map(({ options }) => options["telemetry.otlp.endpoint"]),
        Stream.changes,
        Stream.runForEach(follow),
        Effect.forkScoped
      );
    })
  );
