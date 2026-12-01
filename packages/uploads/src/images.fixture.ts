/**
 * Small images for the service's tests, made with `Bun.Image` and a few chunks written by
 * hand: what a phone adds to a photo, an animated PNG, and headers claiming more pixels than
 * are sent.
 *
 * @packageDocumentation
 */
// An IDAT holds zlib's format, which `Bun.deflateSync` does not write.
import { deflateSync } from "node:zlib";

/** A camera's name, written into a JPEG's EXIF, to look for after an upload. */
export const cameraName = "FixtureCam 9000";

const ascii = (text: string) => new TextEncoder().encode(text);

/**
 * The bytes, one after another.
 * @param parts - The bytes.
 * @returns All of them.
 */
const concat = (...parts: readonly Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;

  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }

  return all;
};

/**
 * Bytes written through a DataView.
 * @param length - How many.
 * @param write - Writes them.
 * @returns The bytes.
 */
const written = (length: number, write: (view: DataView) => void) => {
  const bytes = new Uint8Array(length);

  write(new DataView(bytes.buffer));

  return bytes;
};

/**
 * One PNG chunk, with its CRC.
 * @param type - Its type, such as `IHDR`.
 * @param data - Its data.
 * @returns The chunk.
 */
const pngChunk = (type: string, data: Uint8Array) => {
  const typed = concat(ascii(type), data);

  return concat(
    written(4, (view) => {
      view.setUint32(0, data.length);
    }),
    typed,
    written(4, (view) => {
      view.setUint32(0, Bun.hash.crc32(typed));
    })
  );
};

const pngSignature = Uint8Array.from([0x89, ...ascii("PNG\r\n\u001A\n")]);

/**
 * A PNG of one colour, half transparent, as `Bun.Image` writes it.
 * @param width - Its width.
 * @param height - Its height.
 * @returns The PNG.
 */
export const translucentPng = async (width: number, height: number) => {
  // One pixel of RGBA, red at half opacity, written by hand so `Bun.Image` can scale it.
  const pixel = concat(
    pngSignature,
    pngChunk(
      "IHDR",
      written(13, (view) => {
        view.setUint32(0, 1);
        view.setUint32(4, 1);
        view.setUint8(8, 8);
        view.setUint8(9, 6);
      })
    ),
    pngChunk("IDAT", deflateSync(Uint8Array.from([0, 0xff, 0, 0, 0x80]))),
    pngChunk("IEND", new Uint8Array())
  );

  return await new Bun.Image(pixel).resize(width, height).png().bytes();
};

/**
 * A PNG made animated by an `acTL` chunk after its header, as an APNG's is.
 * @param png - A PNG.
 * @returns The same PNG, declaring two frames.
 */
export const animated = (png: Uint8Array) =>
  concat(
    png.subarray(0, 33),
    pngChunk(
      "acTL",
      written(8, (view) => {
        view.setUint32(0, 2);
        view.setUint32(4, 0);
      })
    ),
    png.subarray(33)
  );

/**
 * A PNG header claiming a size in pixels, with no image after it.
 * @param width - Its claimed width.
 * @param height - Its claimed height.
 * @returns The PNG.
 */
export const claimedPng = (width: number, height: number) =>
  concat(
    pngSignature,
    pngChunk(
      "IHDR",
      written(13, (view) => {
        view.setUint32(0, width);
        view.setUint32(4, height);
        view.setUint8(8, 8);
        view.setUint8(9, 2);
      })
    ),
    pngChunk("IDAT", deflateSync(new Uint8Array(64))),
    pngChunk("IEND", new Uint8Array())
  );

/**
 * An EXIF segment, as a phone writes one: an orientation of 6, turned a quarter clockwise,
 * and the camera's name.
 * @returns The `APP1` segment.
 */
const exif = () => {
  const make = ascii(`${cameraName}\0`);

  // A little-endian TIFF header, one IFD of two entries, then the name it points at.
  const tiff = concat(
    written(8 + 2 + 2 * 12 + 4, (view) => {
      view.setUint16(0, 0x49_49);
      view.setUint16(2, 42, true);
      view.setUint32(4, 8, true);
      view.setUint16(8, 2, true);
      // Make: ASCII, its offset after the IFD.
      view.setUint16(10, 0x01_0f, true);
      view.setUint16(12, 2, true);
      view.setUint32(14, make.length, true);
      view.setUint32(18, 8 + 2 + 2 * 12 + 4, true);
      // Orientation: SHORT, 6.
      view.setUint16(22, 0x01_12, true);
      view.setUint16(24, 3, true);
      view.setUint32(26, 1, true);
      view.setUint16(30, 6, true);
    }),
    make
  );

  const body = concat(ascii("Exif\0\0"), tiff);

  return concat(
    Uint8Array.from([0xff, 0xe1]),
    written(2, (view) => {
      view.setUint16(0, body.length + 2);
    }),
    body
  );
};

/**
 * A JPEG as a phone writes one: stored on its side, with EXIF saying to turn it upright.
 * @param width - Its stored width.
 * @param height - Its stored height.
 * @returns The JPEG.
 */
export const phoneJpeg = async (width: number, height: number) => {
  const plain = await new Bun.Image(await translucentPng(1, 1))
    .resize(width, height)
    .jpeg({ quality: 95 })
    .bytes();

  // The EXIF goes straight after the start-of-image marker.
  return concat(plain.subarray(0, 2), exif(), plain.subarray(2));
};

/**
 * Whether the bytes hold a run of others anywhere.
 * @param bytes - Where to look.
 * @param text - What to look for.
 * @returns Whether it is there.
 */
export const holds = (bytes: Uint8Array, text: string) =>
  Buffer.from(bytes).includes(Buffer.from(text));
