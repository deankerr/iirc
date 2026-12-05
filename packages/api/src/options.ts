/**
 * The Owner's options, under the roots `away` and `telemetry`: when Self is marked away by
 * itself, and where traces are sent (ADR 0016). They are
 * the Owner's rather than a device's, so no device overrides them. Each field is named in full, such as
 * `away.after`, and says what it is and what it starts as in its annotations, which a
 * Frontend reads to offer every field as an option. A field with no `default` is unset until
 * set, and absent from the options in force. This module is the Schema alone, so a
 * Frontend's pure core can derive its options from it without the HTTP contract.
 *
 * @packageDocumentation
 */
import { HttpUrl } from "@iirc/uploads/contract";
import { Schema, SchemaAST, Struct } from "effect";

/** The least and the most minutes `away.after` may be: a minute, and a week. */
const awayAfterBounds = { maximum: 10_080, minimum: 1 } as const;

/** An away message: some text, with no line break or NUL, which no `AWAY` Line can carry. */
const AwayMessage = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.makeFilter(
    (text: string) => !/[\0\r\n]/u.test(text) || "must not contain a line break or NUL"
  )
).annotate({ identifier: "AwayMessage" });

/** The away message Self is marked away with when `away.message` is unset. */
export const defaultAwayMessage = "Away";

/**
 * The options, each named in full, with its
 * description, and with what it starts as where it starts as anything. One with no `default` is optional,
 * and absent until set. They are one flat Struct, so a Frontend lists them by its fields with
 * no tree to walk, and a path names one in full, so a new root needs no new route.
 */
export const OwnerOptions = Schema.Struct({
  "away.after": Schema.optionalKey(
    Schema.Int.check(Schema.isBetween(awayAfterBounds)).annotate({
      description: `How many minutes after the last frontend stops following news the daemon sets away on every network that is not already away, from ${awayAfterBounds.minimum} to ${awayAfterBounds.maximum}. It clears the away it set shortly after a frontend follows news again. When not set, the daemon never sets away by itself.`,
    })
  ),
  "away.message": Schema.optionalKey(
    AwayMessage.annotate({
      description: `The away message used when away.after sets away. When not set, it is ${defaultAwayMessage}.`,
    })
  ),
  "telemetry.otlp.endpoint": Schema.optionalKey(
    HttpUrl.annotate({
      description:
        "Where to send traces: an OpenTelemetry collector's OTLP/HTTP address, an http or https URL such as http://127.0.0.1:4318, to which /v1/traces is added. When not set, no traces are sent.",
    })
  ),
});

/** The decoded form of {@link OwnerOptions}. */
export type OwnerOptions = typeof OwnerOptions.Type;

/** An option's full name, such as `away.after`: one of {@link OwnerOptions}' fields. */
export const OwnerOptionName = Schema.Literals(Struct.keys(OwnerOptions.fields)).annotate({
  description: "An option, such as away.after.",
  identifier: "OwnerOptionName",
});

/** The decoded form of {@link OwnerOptionName}. */
export type OwnerOptionName = typeof OwnerOptionName.Type;

/** Every option's full name, in the Schema's order. */
export const ownerOptionNames: readonly OwnerOptionName[] = OwnerOptionName.literals;

/**
 * What the options start as: each one with a
 * `default` annotation at it, and none of the others.
 */
export const ownerDefaults: OwnerOptions = Schema.decodeSync(OwnerOptions)(
  Object.fromEntries(
    ownerOptionNames.flatMap((name) => {
      const value = SchemaAST.resolve(OwnerOptions.fields[name].ast)?.default;

      return value === undefined ? [] : [[name, value]];
    })
  )
);

/**
 * How far the options have been changed: the sequence of the
 * last Change of one, or `0` before any, to send back as `ifSequence` with a change made
 * from it.
 */
export const OwnerSequence = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * The options in force, each one set or with a
 * default, and the sequence of the last Change of one.
 */
export const OwnerInForce = Schema.Struct({ options: OwnerOptions, sequence: OwnerSequence });

/** The decoded form of {@link OwnerInForce}. */
export type OwnerInForce = typeof OwnerInForce.Type;

/** An option's value, decoded by its Schema. */
export type OwnerOptionValue = Exclude<OwnerOptions[OwnerOptionName], undefined>;

/**
 * An option's value read from JSON, as a journaled Change or a request holds it, by its
 * Schema. Anything its Schema refuses is none.
 * @param option - The option.
 * @param value - Its value, as JSON.
 * @returns The value, or none.
 */
export const ownerValueKept = (
  option: OwnerOptionName,
  value: Schema.Json
): OwnerOptionValue | undefined => {
  const decoded = Schema.decodeOption(Schema.toCodecJson(OwnerOptions.fields[option]))(value);

  return decoded._tag === "Some" ? decoded.value : undefined;
};
