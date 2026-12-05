/**
 * The composition root: the data directory, the production adapters, the Runtime driving
 * the real Client, the uploads package with the settings the options give it and its link
 * listener, the keys, and the API served over HTTP.
 *
 * @packageDocumentation
 */
import { BunFileSystem, BunHttpServer, BunPath } from "@effect/platform-bun";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { client } from "@iirc/client";
import { Credentials, layerCredentials } from "@iirc/credentials";
import { layerSqliteJournal } from "@iirc/journal-sqlite";
import { layerBun as layerKvFile } from "@iirc/kv-file";
import { ModuleData, layerModuleData } from "@iirc/module-data";
import type { Pacing } from "@iirc/outbox";
import { layerRuntime } from "@iirc/runtime";
import { layerSqliteTimelineStore } from "@iirc/timeline-store-sqlite";
import { layer as layerTransport } from "@iirc/transport-bun";
import type { BunTransportOptions } from "@iirc/transport-bun";
import { layerLinkListener, layerStore, layerUploadSettings, layerUploads } from "@iirc/uploads";
import {
  Context,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Latch,
  Layer,
  LogLevel,
  Logger,
  Random,
  Scope,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpRouter } from "effect/http";

import { layerAwayWhenClosed } from "./away-when-closed.ts";
import { ApiRoutes, Heartbeat, Stopping } from "./handlers.ts";
import { ApiKeys } from "./keys.ts";
import { DataDirectoryFailed, holdDataDirectory } from "./lock.ts";
import { layerOwnerConfiguration } from "./options.ts";
import { layerProjector } from "./projector.ts";
import { layerTailLogging } from "./tail.ts";
import { layerTraceExport, layerTracer } from "./telemetry.ts";
import { layerVault } from "./vault.ts";

/** iirc's version, which `iirc --version` prints and the Daemon logs as it starts. */
export const version = "0.0.0";

/** What a Daemon needs besides where to listen. */
export interface DaemonOptions {
  /** Where the Journal, the Timelines, the Credentials, and the keys live. Made, owner-only, if missing. */
  readonly dataDir: string;
  /** The Transport's options, such as extra roots to `trust`. */
  readonly transport?: BunTransportOptions | undefined;
  /** How often the News stream sends a heartbeat. 15 seconds unless given. */
  readonly heartbeat?: Duration.Input | undefined;
  /** How fast Lines may leave each Connection. A burst of 5, then one every 2 s, unless given. */
  readonly pacing?: Pacing | undefined;
  /** How long a hang-up lets queued Lines leave at pace before it hangs up anyway. 5 seconds unless given. */
  readonly hangupDrain?: Duration.Input | undefined;
  /** How long stopping waits for each Network's Connections to close. 5 seconds unless given. */
  readonly stopTimeout?: Duration.Input | undefined;
  /** iirc's version, which the Tail says. {@link version} unless given. */
  readonly version?: string | undefined;
}

/** Where the API listens. */
export interface Listen {
  readonly host: string;
  readonly port: number;
}

/** Loopback only, as ADR 0006 says: remote access goes through a proxy. */
export const defaultListen: Listen = { host: "127.0.0.1", port: 7667 };

/**
 * How long serving waits for requests in flight once asked to stop. By then the Runtime
 * has stopped and every stream still being read has ended, so this only covers reads and
 * a stream whose reader has stopped reading. It does not bound the stop: once it passes,
 * Effect's Bun server still waits in its finalizer for Bun's graceful stop, with no limit,
 * so a client that holds a request open can hold up shutdown.
 */
const gracefulShutdownTimeout = Duration.millis(500);

/**
 * No limit of Bun's on a request's body, whose own of 128 MiB would refuse an upload
 * Uploads' `maxSize` allows, unread and unlogged. An upload is bounded by that option as it
 * is read, and every other body by `maxBodySize` in `handlers.ts`.
 */
const maxRequestBodySize = Number.MAX_SAFE_INTEGER;

/** Closes the Runtime's Scope. Closing it again does nothing. */
class StopRuntime extends Context.Service<StopRuntime, Effect.Effect<void>>()(
  "@iirc/daemon/StopRuntime"
) {}

/** Completes {@link Stopping}. Saying it again does nothing. */
class SayStopping extends Context.Service<SayStopping, Effect.Effect<void>>()(
  "@iirc/daemon/SayStopping"
) {}

/** {@link Stopping}, which {@link SayStopping} completes. */
const layerStopping = Layer.effectContext(
  Effect.gen(function* () {
    const stopping = yield* Latch.make();

    return Context.make(Stopping, stopping.await).pipe(
      Context.add(SayStopping, Effect.asVoid(stopping.open))
    );
  })
);

/**
 * Makes the data directory if it is missing, owner-only, and holds it for as long as the
 * Layer lives.
 * @param dataDir - The data directory.
 * @returns The Layer.
 */
const dataDirectory = (dataDir: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      yield* fs
        .makeDirectory(dataDir, { mode: 0o700, recursive: true })
        .pipe(
          Effect.mapError((error) => new DataDirectoryFailed({ dataDir, reason: error.message }))
        );

      yield* holdDataDirectory(dataDir);
    })
  ).pipe(Layer.provide(BunFileSystem.layer));

// The most a double from Random can hold exactly: 53 bits.
const doubleBits = 2 ** 53;

// A number below `2 ** 53` from seven secure random bytes, the last giving five bits.
const secureBits = (): number =>
  SecureRandom.randomBytesUnsafe(7).reduce(
    (sum, byte, index) => sum + (index === 6 ? byte % 32 : byte) * 256 ** index,
    0
  );

/**
 * Effect's Random from the platform's secure source rather than `Math.random`, for the
 * Runtime, which makes a SASL `SCRAM-SHA-256` nonce from it, so no Ircd can predict one.
 */
const secureRandom: Random.Random = {
  nextDoubleUnsafe: () => secureBits() / doubleBits,
  nextIntUnsafe: secureBits,
};

/**
 * The Runtime in a Scope of its own, which {@link StopRuntime} closes, so the Daemon can
 * stop it before serving stops.
 * @param options - The pacing, and how long endings may take.
 * @returns The Layer.
 */
const runtimeFirstToStop = (options: DaemonOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const close = Scope.close(scope, Exit.void);

      yield* Effect.addFinalizer(() => close);

      const runtime = layerRuntime(client, {
        hangupDrain: options.hangupDrain,
        pacing: options.pacing,
        stopTimeout: options.stopTimeout,
      });

      const built = yield* Layer.buildWithScope(runtime, scope).pipe(
        Effect.provideService(Random.Random, secureRandom)
      );

      return Context.add(built, StopRuntime, close);
    })
  );

/**
 * Everything but the API's HTTP: the data directory held, the Journal, the Credentials and
 * the Vault over them, the module data, the Transport, the Runtime, the Timeline store and
 * its projector, the uploads package and its link listener, and the keys. Each is opened only once the directory is held.
 * @param options - The data directory and the Transport's options.
 * @returns The core.
 */
const layerCore = (options: DaemonOptions) => {
  const { dataDir } = options;

  // The Credentials and the module data are a file each, written whole and readable by the
  // Owner alone. One that cannot be read stops the Daemon as the data directory failing
  // does. Each is given its store here, since both ask for the one `KeyValueStore`.
  const credentials = layerCredentials.pipe(
    Layer.provide(layerKvFile(`${dataDir}/credentials.json`, "text")),
    Layer.catch((error) =>
      Layer.effect(Credentials)(
        Effect.fail(new DataDirectoryFailed({ dataDir, reason: error.message }))
      )
    )
  );

  const data = layerModuleData.pipe(
    Layer.provide(layerKvFile(`${dataDir}/data.json`, "json")),
    Layer.catch((error) =>
      Layer.effect(ModuleData)(
        Effect.fail(new DataDirectoryFailed({ dataDir, reason: error.message }))
      )
    )
  );

  const ports = Layer.mergeAll(
    layerSqliteJournal(`${dataDir}/journal.sqlite`),
    layerVault,
    layerTransport(options.transport)
  );

  const platform = Layer.mergeAll(
    BunFileSystem.layer,
    BunPath.layer,
    Digest.layerWebCrypto,
    SecureRandom.layerWebCrypto
  );

  const access = ApiKeys.layer(dataDir).pipe(Layer.provide(platform));

  const heartbeat =
    options.heartbeat === undefined
      ? Layer.empty
      : Layer.succeed(Heartbeat, Duration.fromInputUnsafe(options.heartbeat));

  // The projector is built after the Runtime and the store, so it is interrupted before
  // either closes, and the Journal closes after all three.
  const timelines = layerProjector.pipe(
    Layer.provideMerge(
      layerSqliteTimelineStore(`${dataDir}/views.sqlite`).pipe(Layer.provide(BunFileSystem.layer))
    )
  );

  // The Uploads keep a row each in a database of their own and their bytes in a directory
  // beside it, under the settings their options and Credentials give, and the link listener
  // follows the settings, binding while Uploads are on and it has an address.
  const uploads = layerLinkListener.pipe(
    Layer.provideMerge(layerUploads),
    Layer.provide(
      Layer.merge(
        layerStore.pipe(Layer.provide(platform)),
        SqliteClient.layer({ filename: `${dataDir}/uploads.sqlite` })
      )
    ),
    // An Upload's id is drawn from the platform's secure source, since it is all that keeps
    // a link from being guessed.
    Layer.provide(platform),
    Layer.provideMerge(layerUploadSettings(`${dataDir}/uploads`))
  );

  // The aways marked when no Frontend is open are folded from the Journal, beside the
  // Runtime, and read the options, which are folded from it too.
  const owned = Layer.mergeAll(timelines, uploads, layerAwayWhenClosed);

  const runtime = runtimeFirstToStop(options).pipe(
    Layer.provideMerge(layerOwnerConfiguration),
    Layer.provideMerge(ports)
  );

  // Traces go to the collector `telemetry.otlp.endpoint` names, sent by fetch.
  const traces = layerTraceExport(options.version ?? version).pipe(
    Layer.provide(FetchHttpClient.layer)
  );

  return Layer.mergeAll(
    Layer.merge(owned, traces).pipe(
      Layer.provideMerge(runtime),
      Layer.provideMerge(Layer.merge(data, credentials))
    ),
    access,
    heartbeat,
    layerStopping
  ).pipe(Layer.provide(dataDirectory(dataDir)));
};

// Built after serving, so it closes first: the Runtime stops, every Owner input still
// waiting fails with `NetworkStopped`, and every stream a Frontend follows ends, and only
// then does serving stop. The streams end after the Runtime stops, not before: a Frontend
// whose stream ended would follow again while the Runtime stops, and that stream be cut.
const stopsFirst = Layer.effectDiscard(
  Effect.gen(function* () {
    const stop = yield* StopRuntime;
    const say = yield* SayStopping;

    yield* Effect.addFinalizer(() => Effect.ensuring(stop, say));
  })
);

/**
 * The Daemon: the core, provided outside `HttpRouter.serve`, which forks the MemoMap and
 * would build anything shared inside it twice, and the API served on `listen`. Outermost
 * are the Tail with its Logger, so everything the Daemon builds and runs logs into it, and
 * the Daemon's Tracer, so every span it makes, a request's among them, can be exported.
 * @param options - The data directory and the Transport's options.
 * @param listen - Where to listen.
 * @returns The Daemon, which runs for as long as the Layer lives, and its `HttpServer`.
 */
export const layerDaemon = (options: DaemonOptions, listen: Listen = defaultListen) =>
  stopsFirst.pipe(
    Layer.provideMerge(
      HttpRouter.serve(ApiRoutes, { disableLogger: true }).pipe(
        Layer.provideMerge(
          BunHttpServer.layer({
            gracefulShutdownTimeout,
            hostname: listen.host,
            maxRequestBodySize,
            port: listen.port,
          })
        )
      )
    ),
    Layer.provide(layerCore(options)),
    Layer.provideMerge(layerTracer),
    Layer.provideMerge(layerTailLogging(options.version ?? version))
  );

const logfmtToStderr = Logger.withConsoleError(Logger.formatLogFmt);

/**
 * Logs as logfmt to stderr, so stdout holds only what a command was asked for. It writes
 * `Info` and above whatever the minimum level in force is, since the Daemon lowers that to
 * keep the Tail's `Debug` lines, and they are not for stderr.
 */
export const layerLogger = Logger.layer([
  Logger.make((options: Logger.Options<unknown>) => {
    if (LogLevel.isGreaterThanOrEqualTo(options.logLevel, "Info")) {
      logfmtToStderr.log(options);
    }
  }),
]);
