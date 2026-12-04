/**
 * Runs the steps that apply to a file, in order, each over what the one before left.
 *
 * @packageDocumentation
 */
import { Effect } from "effect";

import type { UploadRefused } from "./contract.ts";
import { headLength } from "./kind.ts";
import type { SettingsOn } from "./settings.ts";
import type { Detected, Step } from "./step.ts";
import { steps } from "./steps.ts";

/** What the pipeline left: the file to keep, its type, and a thumbnail when one was made. */
interface Piped {
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly thumbnail: Uint8Array | undefined;
}

/**
 * The steps that apply to a file, in the order they run.
 * @param detected - What its first bytes are.
 * @param settings - The settings in force.
 * @returns The steps.
 */
export const stepsFor = (detected: Detected, settings: SettingsOn): readonly Step[] =>
  steps.filter((step) => step.applies(detected, settings));

/**
 * Whether any of the steps reads the whole file, so it must be held in memory.
 * @param applying - The steps that apply.
 * @returns Whether the file is held.
 */
export const needsBytes = (applying: readonly Step[]) =>
  applying.some((step) => step.needs === "bytes");

/**
 * Runs the steps, each a span named for it, such as `uploads.image`, annotated with what it
 * did.
 * @param applying - The steps that apply, in order.
 * @param detected - What the file was detected as.
 * @param settings - The settings in force.
 * @param bytes - The whole file when a step needs its bytes, and its start otherwise.
 * @returns What the steps left, or the refusal that ended them.
 */
export const runSteps = Effect.fnUntraced(function* (
  applying: readonly Step[],
  detected: Detected,
  settings: SettingsOn,
  bytes: Uint8Array
) {
  let piped: Piped = { bytes, thumbnail: undefined, type: detected.type };

  for (const step of applying) {
    const input = {
      bytes: step.needs === "head" ? piped.bytes.subarray(0, headLength) : piped.bytes,
      detected: { kind: detected.kind, type: piped.type },
      settings,
    };

    // Suspended, so whatever a step does before its Effect runs is inside its span.
    const { outcome, thumbnail } = yield* Effect.suspend(() => step.run(input)).pipe(
      Effect.tap((result) =>
        Effect.annotateCurrentSpan({
          "uploads.step.outcome": result.outcome._tag,
          "uploads.step.thumbnail": result.thumbnail !== undefined,
        })
      ),
      Effect.tapError((refused: UploadRefused) =>
        Effect.annotateCurrentSpan({
          "uploads.step.outcome": "Refused",
          "uploads.step.reason": refused.reason._tag,
        })
      ),
      Effect.withSpan(`uploads.${step.name}`)
    );

    piped = {
      bytes: outcome._tag === "Replaced" ? outcome.bytes : piped.bytes,
      thumbnail: thumbnail ?? piped.thumbnail,
      type: outcome._tag === "Replaced" ? outcome.type : piped.type,
    };
  }

  return piped;
});
