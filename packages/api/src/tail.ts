/**
 * The Tail on the wire: a line the Daemon logged, the Tail whole, and the events of the
 * stream that follows it. The Tail is held in the Daemon's memory and gone when it
 * restarts, so nothing here is journaled and no line names an Entry.
 *
 * @packageDocumentation
 */
import { Instant } from "@iirc/client";
import { Schema } from "effect";

import { After } from "./schemas.ts";

/** How severe a line is, from `Debug`, the least the Tail keeps, to `Fatal`. */
export const TailLevel = Schema.Literals(["Debug", "Info", "Warn", "Error", "Fatal"]);

/** The decoded form of {@link TailLevel}. */
export type TailLevel = typeof TailLevel.Type;

/**
 * Which line of this Daemon's Tail it is: `1` for the first it logged, counting up, so a
 * line dropped from the Tail leaves its number unused.
 */
export const TailNumber = Schema.Int.check(
  Schema.isBetween({ maximum: Number.MAX_SAFE_INTEGER, minimum: 1 })
);

/**
 * One annotation's value as a line keeps it: a string, a finite number, a boolean, or null
 * as it was logged, and anything else as its text.
 */
export const TailField = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]);

/** The decoded form of {@link TailField}. */
export type TailField = typeof TailField.Type;

/**
 * The span a line was logged inside: its name, such as `http.server GET`, and how long it
 * had run when the line was logged, in milliseconds.
 */
export const TailSpan = Schema.Struct({
  duration: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  name: Schema.String,
});

/** The decoded form of {@link TailSpan}. */
export type TailSpan = typeof TailSpan.Type;

/**
 * One line the Daemon logged: its number, the instant it was logged, its level, its words,
 * its annotations as fields, such as `network`, the span it was logged inside, if any, and,
 * when it was logged with one, its cause as text. Every string is text the Daemon wrote
 * down, which may hold an Ircd's or a stranger's words, so a Frontend shows it as text,
 * never as markup.
 */
export const TailLine = Schema.Struct({
  annotations: Schema.Record(Schema.String, TailField),
  at: Instant,
  cause: Schema.optionalKey(Schema.String),
  level: TailLevel,
  message: Schema.String,
  n: TailNumber,
  span: Schema.optionalKey(TailSpan),
});

/** The decoded form of {@link TailLine}. */
export type TailLine = typeof TailLine.Type;

/**
 * Which Daemon a Tail is of: its version, and the instant it started. A Daemon that
 * restarted has started anew, so a Frontend holding another `started` holds another Tail.
 */
export const TailDaemon = Schema.Struct({ started: Instant, version: Schema.String });

/** The decoded form of {@link TailDaemon}. */
export type TailDaemon = typeof TailDaemon.Type;

/** The Tail whole, oldest first, with the Daemon it is of. */
export const TailRead = Schema.Struct({
  lines: Schema.Array(TailLine),
  started: Instant,
  version: Schema.String,
});

/** The decoded form of {@link TailRead}. */
export type TailRead = typeof TailRead.Type;

/**
 * One event of the stream of the Tail: `daemon` comes first as the stream opens, saying
 * which Daemon it is of, with no id; `line` carries one line, with its number as its id;
 * and `heartbeat` says the stream is alive. A Frontend that followed after a number from
 * another Daemon, as `daemon` shows, reads the Tail again.
 */
export const TailEvent = Schema.Union([
  Schema.Struct({
    data: Schema.fromJsonString(TailDaemon),
    event: Schema.Literal("daemon"),
  }),
  Schema.Struct({
    data: Schema.fromJsonString(TailLine),
    event: Schema.Literal("line"),
    id: After,
  }),
  Schema.Struct({
    data: Schema.fromJsonString(Schema.Struct({})),
    event: Schema.Literal("heartbeat"),
  }),
]);

/** The decoded form of {@link TailEvent}. */
export type TailEvent = typeof TailEvent.Type;
