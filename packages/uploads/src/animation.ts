/**
 * What an image's container says of its frames and encoding, read from its chunks. This is
 * checked here because `Bun.Image` reads only the first frame of an animated GIF or APNG,
 * so re-encoding one would keep a still, and it says nothing of whether a WebP is lossless.
 *
 * @packageDocumentation
 */

/**
 * The four ASCII characters at a place in the bytes, such as a chunk's type.
 * @param bytes - The bytes.
 * @param at - Where the characters begin.
 * @returns The characters.
 */
const fourCc = (bytes: Uint8Array, at: number) =>
  String.fromCodePoint(...bytes.subarray(at, at + 4));

/**
 * The type of each PNG chunk, in order, up to the first `IDAT` or the end of the bytes.
 * `acTL` must come before the first `IDAT`, so nothing after it is read.
 * @param bytes - A PNG, from its signature.
 * @returns The chunk types.
 */
const pngChunks = (bytes: Uint8Array): readonly string[] => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found: string[] = [];

  // Each chunk is its length, its type, its data and a CRC, after the 8-byte signature.
  for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = fourCc(bytes, at + 4);

    found.push(type);

    if (type === "IDAT") {
      break;
    }
  }

  return found;
};

/**
 * The FourCC of each chunk of a WebP's RIFF container, in order.
 * @param bytes - A WebP, from its `RIFF` header.
 * @returns The chunk FourCCs.
 */
const webpChunks = (bytes: Uint8Array): readonly string[] => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found: string[] = [];

  // Each chunk is its FourCC, its little-endian size and its data, padded to an even
  // length, after the 12-byte `RIFF <size> WEBP` header. Bytes past the end the header
  // declares are no part of the image, as a decoder reads it, and neither is a chunk whose
  // data runs past that end.
  const end = bytes.length < 8 ? 0 : Math.min(bytes.length, 8 + view.getUint32(4, true));

  for (let at = 12; at + 8 <= end;) {
    const size = view.getUint32(at + 4, true);

    if (at + 8 + size > end) {
      break;
    }

    found.push(fourCc(bytes, at));
    at += 8 + size + (size % 2);
  }

  return found;
};

/**
 * Whether an image has more than one frame: a GIF always counts, a PNG by its `acTL`
 * chunk, and a WebP by its `ANIM` chunk. Any other type does not.
 * @param type - The media type its bytes were detected as.
 * @param bytes - All of it.
 * @returns Whether it is animated.
 */
export const isAnimated = (type: string, bytes: Uint8Array): boolean => {
  switch (type) {
    case "image/gif": {
      return true;
    }

    case "image/png": {
      return pngChunks(bytes).includes("acTL");
    }

    case "image/webp": {
      return webpChunks(bytes).includes("ANIM");
    }

    default: {
      return false;
    }
  }
};

/**
 * Whether a WebP's image is lossless, held in a `VP8L` chunk rather than a lossy `VP8 ` one.
 * @param bytes - A WebP, from its `RIFF` header.
 * @returns Whether it is lossless.
 */
export const isLosslessWebp = (bytes: Uint8Array): boolean => webpChunks(bytes).includes("VP8L");
