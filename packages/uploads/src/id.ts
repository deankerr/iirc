/**
 * An Upload's id, drawn from Effect's `Random`.
 *
 * @packageDocumentation
 */
import { Effect, Random } from "effect";

import { UploadId } from "./contract.ts";

/**
 * How many random bytes make an Upload's id: 80 bits. The id is all that makes a link
 * unguessable, since the Link listener asks for nothing else.
 */
export const idBytes = 10;

/** Crockford's base32, lower case: no `i`, `l`, `o` or `u`, so an id is hard to misread. */
const crockfordAlphabet = "0123456789abcdefghjkmnpqrstvwxyz";

const bitsPerCharacter = 5;

/**
 * The text of an Upload's id, big-endian, five bits to a character.
 * @param bytes - Exactly `idBytes` bytes.
 * @returns Sixteen lower case Crockford base32 characters, five bits each.
 */
export const encodeUploadId = (bytes: Uint8Array): string => {
  if (bytes.length !== idBytes) {
    throw new RangeError(`An Upload id is ${idBytes} bytes, not ${bytes.length}`);
  }

  let text = "";
  let buffer = 0;
  let held = 0;

  for (const byte of bytes) {
    buffer = buffer * 256 + byte;
    held += 8;

    while (held >= bitsPerCharacter) {
      held -= bitsPerCharacter;
      text += crockfordAlphabet[Math.floor(buffer / 2 ** held) % 32];
    }

    buffer %= 2 ** held;
  }

  return text;
};

/** A new id, from `idBytes` bytes of Effect's `Random`. */
export const makeUploadId: Effect.Effect<UploadId> = Effect.map(
  Effect.forEach(Array.from({ length: idBytes }), () =>
    Random.nextIntBetween(0, 256, { halfOpen: true })
  ),
  (bytes) => UploadId.make(encodeUploadId(Uint8Array.from(bytes)))
);
