/**
 * Stand-ins for what the uploads service is given, for tests: an upload store over a `Map`,
 * and settings that never change.
 *
 * @packageDocumentation
 */
import type { Duration } from "effect";
import { Effect, Layer, Option, Stream } from "effect";

import type { Settings, SettingsOn } from "./settings.ts";
import { UploadSettings } from "./settings.ts";
import { StoreMissing, UploadStore } from "./store.ts";

/**
 * An upload store over a `Map` of each key to its bytes. A put keeps nothing until its
 * stream ends, so one that fails or is interrupted leaves the `Map` as it was.
 * @param held - What the store holds, which a test may read or seed. A new `Map` if not given.
 * @returns The store.
 */
export const layerMemoryStore = (held = new Map<string, Uint8Array>()) =>
  Layer.succeed(UploadStore)({
    delete: (key) =>
      Effect.sync(() => {
        held.delete(key);
      }),
    put: (key, bytes) =>
      Stream.runCollect(bytes).pipe(
        Effect.map((chunks) =>
          held.set(key, Uint8Array.from(chunks.flatMap((chunk) => [...chunk])))
        ),
        Effect.asVoid
      ),
    read: (key, range) =>
      Effect.suspend(() => {
        const bytes = held.get(key);

        return bytes === undefined
          ? Effect.fail(new StoreMissing())
          : Effect.succeed(Stream.make(bytes.slice(range?.start ?? 0, range?.end ?? bytes.length)));
      }),
  });

/**
 * Settings with Uploads on, from defaults a test may override: links under
 * `https://files.example`, a limit of 1 MB, no expiry and no link listener.
 * @param overrides - What differs from the defaults.
 * @returns The settings.
 */
export const settingsOn = (overrides: Partial<Omit<SettingsOn, "_tag">> = {}): SettingsOn => ({
  _tag: "On",
  expireAfter: Option.none<Duration.Duration>(),
  images: { maxEdge: 2560, process: true },
  listen: Option.none(),
  maxSize: 1_000_000,
  publicUrl: "https://files.example",
  store: { _tag: "Disk", directory: "uploads" },
  ...overrides,
});

/**
 * Settings that are in force for as long as the Layer lives, and never change.
 * @param settings - The settings.
 * @returns The Layer.
 */
export const layerSettings = (settings: Settings) =>
  Layer.succeed(UploadSettings)({ changes: Stream.never, current: Effect.succeed(settings) });

export { translucentPng } from "./images.fixture.ts";
