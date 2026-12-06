import { Schema } from "effect";

import { CredentialName, OutboundLine, SecretLine } from "../protocol/line.ts";
import { IrcdAddress } from "./configuration.ts";
import { ConnectionId, Instant, IntentId, TimerId } from "./ids.ts";
import type { Input } from "./input.ts";

/**
 * Everything a Client can ask the driver to do. Outputs are carried out in order.
 */
export const Output = Schema.TaggedUnion({
  /**
   * Check the Ircd's SASL `SCRAM-SHA-256` server-final message, in base64 as it came,
   * against the exchange the driver holds for the Connection. The driver steps the result
   * as a `ScramChecked` at once.
   */
  CheckScram: { connection: ConnectionId, serverFinal: Schema.String },
  /**
   * Open a new Connection, numbered by the Client. The address is worked out, not copied:
   * while an STS policy holds for the host, it is TLS on the policy's port, whatever
   * Configuration says. A failed TLS Connection is never retried in plaintext.
   * `certificate` names the Credential holding the client certificate to present, on a
   * TLS Connection whose Configuration names one.
   */
  Dial: {
    certificate: Schema.optionalKey(CredentialName),
    connection: ConnectionId,
    ircd: IrcdAddress,
  },
  /** End a Connection. The Client still waits for its `Closed`. */
  Hangup: { connection: ConnectionId },
  /**
   * Send a Line. It counts as sent unless an `Unsent` input says otherwise. `intent` is set
   * on every Line of a `Say` or an action, so an `Unsent` can be tied back to what it was
   * for.
   */
  Send: {
    connection: ConnectionId,
    intent: Schema.optionalKey(IntentId),
    line: OutboundLine,
  },
  /** Send a Line with a Credential filled in by the driver, which the Client knows only by name. */
  SendSecret: { connection: ConnectionId, line: SecretLine },
  /** Set a timer to fire at an instant, replacing any earlier one with the same id, or cancel it with `null`. */
  Wake: { at: Schema.NullOr(Instant), timer: TimerId },
});

/** The decoded form of {@link Output}. */
export type Output = typeof Output.Type;

/** The timers that are set, and when each is due. */
export type TimerTable = ReadonlyMap<TimerId, Instant>;

/**
 * The timer table is a fold over each step's input and outputs. A timer is set by
 * the last `Wake` for its id, and is one-shot: a `Fired` input whose `due` matches the
 * table consumes it, so the timer is gone unless that step's outputs set it again. A
 * stale `Fired`, whose `due` does not match, changes nothing. The driver folds this
 * over every step, and so does the test kit.
 * @param table - The timers set before this step.
 * @param input - The step's input.
 * @param outputs - The step's outputs, in order.
 * @returns The timers set after it.
 */
export const timers = (table: TimerTable, input: Input, outputs: readonly Output[]): TimerTable => {
  const next = new Map(table);

  if (input._tag === "Fired" && next.get(input.timer) === input.due) {
    next.delete(input.timer);
  }

  for (const output of outputs) {
    if (output._tag === "Wake") {
      if (output.at === null) {
        next.delete(output.timer);
      } else {
        next.set(output.timer, output.at);
      }
    }
  }

  return next;
};
