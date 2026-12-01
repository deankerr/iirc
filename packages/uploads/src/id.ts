/**
 * An Upload's id, drawn from a secure source of random bytes, never Effect's `Random`, whose
 * default is `Math.random`: the id is all that keeps a link from being guessed.
 *
 * @packageDocumentation
 */
import { Effect } from "effect";
import { SecureRandom } from "effect/crypto";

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

/** A new id, from `idBytes` bytes of the secure source. */
export const makeUploadId: Effect.Effect<UploadId, never, SecureRandom.SecureRandom> =
  SecureRandom.SecureRandom.pipe(
    Effect.flatMap((random) => random.randomBytes(idBytes)),
    Effect.map((bytes) => UploadId.make(encodeUploadId(bytes)))
  );
