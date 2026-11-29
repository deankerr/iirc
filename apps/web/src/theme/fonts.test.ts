import { readFileSync } from "node:fs";

import { FontFamily, fontNames } from "@iirc/api";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { draftInFaces, fontStack, monoStack } from "./fonts.ts";

// Vitest hands a stylesheet to a test as nothing, even with `?raw`, so it is read as a file.
const fontFaces = readFileSync(new URL("fonts.css", import.meta.url), "utf-8");

/** Each family `fonts.css` declares, with the weights and styles of its faces. */
const declared = new Map<string, Set<string>>();

for (const face of fontFaces.matchAll(/@font-face \{(?<body>[^}]*)\}/gu)) {
  const body = face.groups?.body ?? "";
  const family = /font-family: "(?<name>[^"]+)"/u.exec(body)?.groups?.name ?? "";
  const style = /font-style: (?<style>\w+)/u.exec(body)?.groups?.style ?? "";
  const weight = /font-weight: (?<weight>[\d ]+);/u.exec(body)?.groups?.weight ?? "";
  const faces = declared.get(family) ?? new Set();

  faces.add(`${weight} ${style}`);
  declared.set(family, faces);
}

describe("the fonts", () => {
  it("draw each font named ahead of the device's own of its kind, and the device's alone for system and system-sans", () => {
    expect(fontNames.map(fontStack)).toStrictEqual([
      "var(--font-device)",
      '"JetBrains Mono Variable", var(--font-device)',
      '"IBM Plex Mono", var(--font-device)',
      '"Source Code Pro Variable", var(--font-device)',
      '"Commit Mono", var(--font-device)',
      '"Atkinson Hyperlegible Mono Variable", var(--font-device)',
      "var(--font-device-sans)",
      '"IBM Plex Sans Variable", var(--font-device-sans)',
      '"Atkinson Hyperlegible Next Variable", var(--font-device-sans)',
      '"Source Sans 3 Variable", var(--font-device-sans)',
      '"Inter Variable", var(--font-device-sans)',
    ]);
  });

  it("draw IRC's monospace formatting in the font chosen when it is monospace, and in the device's own monospace font beside a sans one", () => {
    expect(Object.fromEntries(fontNames.map((font) => [font, monoStack(font)]))).toStrictEqual({
      "atkinson-hyperlegible-mono": '"Atkinson Hyperlegible Mono Variable", var(--font-device)',
      "atkinson-hyperlegible-next": "var(--font-device)",
      "commit-mono": '"Commit Mono", var(--font-device)',
      "ibm-plex-mono": '"IBM Plex Mono", var(--font-device)',
      "ibm-plex-sans": "var(--font-device)",
      inter: "var(--font-device)",
      "jetbrains-mono": '"JetBrains Mono Variable", var(--font-device)',
      "source-code-pro": '"Source Code Pro Variable", var(--font-device)',
      "source-sans-3": "var(--font-device)",
      system: "var(--font-device)",
      "system-sans": "var(--font-device)",
    });
  });

  it("draw a family the device has as exactly one quoted family, then the device's own monospace font, which draws it when the device lacks it", () => {
    const family = Schema.decodeSync(FontFamily);

    expect(
      ["Fira Code", "Noto Sans CJK JP", "a;b)}"].map((name) => [
        fontStack(family(name)),
        monoStack(family(name)),
      ])
    ).toStrictEqual([
      ['"Fira Code", var(--font-device)', "var(--font-device)"],
      ['"Noto Sans CJK JP", var(--font-device)', "var(--font-device)"],
      ['"a;b)}", var(--font-device)', "var(--font-device)"],
    ]);
  });

  it("let the Composer draw a draft in real faces only in a font named as monospace", () => {
    const family = Schema.decodeSync(FontFamily);

    expect({
      deviceMono: draftInFaces("system"),
      deviceSans: draftInFaces("system-sans"),
      family: draftInFaces(family("Fira Code")),
      namedMono: draftInFaces("jetbrains-mono"),
      namedSans: draftInFaces("inter"),
    }).toStrictEqual({
      deviceMono: true,
      deviceSans: false,
      family: false,
      namedMono: true,
      namedSans: false,
    });
  });
});
