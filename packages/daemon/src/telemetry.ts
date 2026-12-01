/**
 * Traces sent to a collector: while `telemetry.otlp.endpoint` is set, every span the Daemon
 * ends is exported by Effect's OTLP tracer to that address, and while it is unset no
 * exporter exists and nothing is sent. The option is followed as it changes, with no
 * restart.
 *
 * @packageDocumentation
 */
import { Context, Effect, Layer, MutableRef, Stream, Tracer } from "effect";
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
 * Installs an exporter to an endpoint for as long as the Scope lives: spans made from here
 * on go to it, and as the Scope closes, spans are made by Effect's own Tracer again and
 * what the exporter holds is sent.
 * @param endpoint - The collector's OTLP/HTTP address, to which `/v1/traces` is added.
 * @param version - The Daemon's version, which the traces name.
 * @returns The effect, in a Scope.
 */
const install = Effect.fnUntraced(function* (endpoint: string, version: string) {
  const inForce = yield* TracerInForce;

  const built = yield* Layer.build(
    OtlpTracer.layer({
      resource: { serviceName: "iirc", serviceVersion: version },
      url: `${endpoint}/v1/traces`,
    }).pipe(Layer.provide(OtlpSerialization.layerJson))
  );

  yield* Effect.acquireRelease(
    Effect.sync(() => MutableRef.set(inForce, Context.get(built, Tracer.Tracer))),
    () => Effect.sync(() => MutableRef.set(inForce, Tracer.nativeTracer))
  );

  yield* Effect.logInfo("Exporting traces").pipe(Effect.annotateLogs({ endpoint }));
});

/**
 * Follows `telemetry.otlp.endpoint`: an exporter to each address it is set to, the one
 * before removed first, and none while it is unset.
 * @param version - The Daemon's version, which the traces name.
 * @returns The Layer, which follows the option for as long as it lives.
 */
export const layerTraceExport = (version: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const owner = yield* OwnerConfiguration;

      // An exporter lives while its stream does, which is until the option changes.
      yield* owner.changes.pipe(
        Stream.map(({ options }) => options["telemetry.otlp.endpoint"]),
        Stream.changes,
        Stream.switchMap((endpoint) =>
          endpoint === undefined
            ? Stream.empty
            : Stream.scoped(
                Stream.fromEffect(install(endpoint, version)).pipe(Stream.concat(Stream.never))
              )
        ),
        Stream.runDrain,
        Effect.forkScoped
      );
    })
  );
