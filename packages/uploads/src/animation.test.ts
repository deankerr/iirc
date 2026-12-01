import { describe, expect, it } from "@effect/vitest";

import { isAnimated, isLosslessWebp } from "./animation.ts";

const ascii = (text: string) => [...new TextEncoder().encode(text)];

/**
 * Four bytes holding a whole number.
 * @param value - The number.
 * @param littleEndian - Whether the least significant byte is first.
 * @returns The bytes.
 */
const u32 = (value: number, littleEndian: boolean) => {
  const bytes = new Uint8Array(4);

  new DataView(bytes.buffer).setUint32(0, value, littleEndian);

  return [...bytes];
};

/**
 * A PNG of chunks of these types, each with as many bytes of data as given, CRCs left as
 * zero.
 * @param chunks - Each chunk's type and data length.
 * @returns The PNG.
 */
const png = (...chunks: readonly (readonly [string, number])[]) =>
  Uint8Array.from([
    0x89,
    ...ascii("PNG\r\n\u001A\n"),
    ...chunks.flatMap(([type, length]) => [
      ...u32(length, false),
      ...ascii(type),
      ...Array.from({ length }, () => 0),
      ...u32(0, false),
    ]),
  ]);

/**
 * A WebP of chunks of these FourCCs, each with as many bytes of data as given, an odd size
 * padded.
 * @param chunks - Each chunk's FourCC and size.
 * @returns The WebP.
 */
const webp = (...chunks: readonly (readonly [string, number])[]) => {
  const body = chunks.flatMap(([fourCc, size]) => [
    ...ascii(fourCc),
    ...u32(size, true),
    ...Array.from({ length: size + (size % 2) }, () => 0),
  ]);

  return Uint8Array.from([
    ...ascii("RIFF"),
    ...u32(4 + body.length, true),
    ...ascii("WEBP"),
    ...body,
  ]);
};

/**
 * A WebP whose RIFF header declares it ends just after its last chunk's header, before
 * that chunk's data.
 * @param whole - A WebP whose last chunk holds 6 bytes.
 * @returns The same bytes, declaring 6 fewer.
 */
const cutInside = (whole: Uint8Array) => {
  const cut = new Uint8Array(whole);

  new DataView(cut.buffer).setUint32(4, whole.length - 8 - 6, true);

  return cut;
};

describe("whether an image is animated", () => {
  it.each([
    ["a GIF, whatever its frames", "image/gif", Uint8Array.from(ascii("GIF89a")), true],
    [
      "a PNG with acTL before its IDAT",
      "image/png",
      png(["IHDR", 13], ["acTL", 8], ["IDAT", 4], ["IEND", 0]),
      true,
    ],
    ["a PNG with no acTL", "image/png", png(["IHDR", 13], ["IDAT", 4], ["IEND", 0]), false],
    [
      "a PNG whose acTL comes after IDAT, which is not APNG",
      "image/png",
      png(["IHDR", 13], ["IDAT", 4], ["acTL", 8], ["IEND", 0]),
      false,
    ],
    ["a PNG cut off inside its first chunk", "image/png", png(["IHDR", 13]).subarray(0, 12), false],
    [
      "a WebP with an ANIM chunk",
      "image/webp",
      webp(["VP8X", 10], ["ICCP", 3], ["ANIM", 6], ["ANMF", 16]),
      true,
    ],
    ["a WebP with no ANIM chunk", "image/webp", webp(["VP8X", 10], ["VP8 ", 9]), false],
    [
      "a still WebP whose RIFF ends inside an ANIM chunk",
      "image/webp",
      cutInside(webp(["VP8 ", 9], ["ANIM", 6])),
      false,
    ],
    [
      "a still WebP followed by an ANIM chunk past the end its RIFF header declares",
      "image/webp",
      Uint8Array.from([...webp(["VP8 ", 9]), ...ascii("ANIM"), ...u32(6, true), 0, 0, 0, 0, 0, 0]),
      false,
    ],
    ["a JPEG", "image/jpeg", Uint8Array.from([0xff, 0xd8, 0xff]), false],
  ] as const)("is %s", (_, type, bytes, animated) => {
    expect(isAnimated(type, bytes)).toBe(animated);
  });
});

describe("whether a WebP is lossless", () => {
  it.each([
    ["a simple lossless WebP", webp(["VP8L", 5]), true],
    [
      "an extended one, after its colour profile",
      webp(["VP8X", 10], ["ICCP", 7], ["VP8L", 5]),
      true,
    ],
    ["a lossy one with alpha", webp(["VP8X", 10], ["ALPH", 3], ["VP8 ", 9]), false],
  ] as const)("is %s", (_, bytes, lossless) => {
    expect(isLosslessWebp(bytes)).toBe(lossless);
  });
});
