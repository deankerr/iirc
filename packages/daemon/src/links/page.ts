/**
 * What a page and a plain text say, read from their first bytes.
 *
 * @packageDocumentation
 */
import { MIMEType } from "node:util";

import type { LinkRead } from "@iirc/api";
import { Option } from "effect";
import { decodeHTML, decodeHTMLAttribute } from "entities/decode";

/** A page's answer, before the read adds the address it ended at. */
type PageWords = Omit<Extract<LinkRead, { kind: "page" }>, "link">;

const titleLimit = 200;
const descriptionLimit = 500;
const linesLimit = 10;

/** How far into a page its `<meta charset>` is looked for, as the HTML standard's prescan. */
const prescanBytes = 1024;

/**
 * A `Content-Type`, parsed, or nothing when it does not parse.
 * @param header - The header.
 * @returns The type.
 */
export const mimeOf = (header: string | null | undefined) =>
  Option.getOrUndefined(Option.liftThrowable((text: string) => new MIMEType(text))(header ?? ""));

/**
 * The encoding a label names, as `TextDecoder` knows it, or nothing for an unknown label.
 * @param label - The label.
 * @returns The encoding.
 */
const encodingOf = (label: string | null | undefined) =>
  Option.getOrUndefined(
    // SAFETY: `TextDecoder` takes any WHATWG label and throws on an unknown one, which is
    // nothing here; its type lists only some labels.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above.
    Option.liftThrowable((text: string) => new TextDecoder(text.trim() as "utf-8").encoding)(
      label ?? ""
    )
  );

/**
 * A decoder for an encoding `TextDecoder` named.
 * @param encoding - The encoding.
 * @returns The decoder.
 */
// SAFETY: every encoding here is one `TextDecoder` itself named, or UTF-8.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above.
const decoderOf = (encoding: string) => new TextDecoder(encoding as "utf-8");

const bomEncoding = (bytes: Uint8Array) => {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return "utf-8";
  }

  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return "utf-16le";
  }

  return bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : undefined;
};

/**
 * The encoding a page's `<meta>` declares in its first bytes, read as Latin-1, which keeps
 * every ASCII byte where it is whatever the encoding.
 * @param bytes - The page.
 * @returns The encoding, or nothing.
 */
const metaEncoding = async (bytes: Uint8Array) => {
  let found: string | undefined;

  await new HTMLRewriter()
    .on("meta", {
      element: (meta) => {
        const equiv = meta.getAttribute("http-equiv")?.toLowerCase() === "content-type";
        const content = equiv ? mimeOf(meta.getAttribute("content")) : undefined;

        found ??= encodingOf(meta.getAttribute("charset") ?? content?.params.get("charset"));
      },
    })
    .transform(new Response(new TextDecoder("latin1").decode(bytes.subarray(0, prescanBytes))))
    .text();

  // The HTML standard reads a `<meta>` that declares UTF-16 as UTF-8, since it was readable.
  return found !== undefined && found.startsWith("utf-16") ? "utf-8" : found;
};

/**
 * Decodes bytes by the encoding they declare: a byte order mark, then the `Content-Type`'s
 * `charset`, then for a page its `<meta>`, else UTF-8.
 * @param bytes - The bytes.
 * @param type - The `Content-Type`.
 * @param meta - The encoding a page's `<meta>` declares, if it is a page.
 * @returns The text.
 */
const decode = (bytes: Uint8Array, type: MIMEType, meta?: string) =>
  decoderOf(bomEncoding(bytes) ?? encodingOf(type.params.get("charset")) ?? meta ?? "utf-8").decode(
    bytes
  );

/**
 * Text with its runs of space made one, cut to a limit of code points, or nothing for none.
 * @param text - The text.
 * @param limit - The most it keeps.
 * @returns The text.
 */
const tidy = (text: string | undefined, limit: number) => {
  // oxlint-disable-next-line typescript/no-misused-spread -- the limit counts code points, never half a surrogate pair.
  const kept = [...(text?.replaceAll(/\s+/gu, " ").trim() ?? "")].slice(0, limit).join("");

  return kept === "" ? null : kept;
};

/**
 * An `http` or `https` address, resolved against a base.
 * @param href - The address, as written.
 * @param base - What it is relative to.
 * @returns The address, or nothing.
 */
const httpAddress = (href: string | undefined, base: string) => {
  const url = href === undefined ? null : URL.parse(href.trim(), base);

  return url?.protocol === "http:" || url?.protocol === "https:" ? url.href : undefined;
};

/**
 * A size a page stated, in whole pixels above zero.
 * @param text - The size, as written.
 * @returns The size, or nothing.
 */
const pixels = (text: string | undefined) => {
  const trimmed = text?.trim() ?? "";
  const value = trimmed === "" ? Number.NaN : Number(trimmed);

  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
};

/** One `og:image` and the properties that follow it. */
interface OgImage {
  url?: string;
  secure?: string;
  width?: string;
  height?: string;
}

/**
 * Adds an `og:image` property to the image it belongs to. A root, `og:image` or its alias
 * `og:image:url`, starts one when it names another address than the last image's, so a root
 * repeated by its alias, or one after a `secure_url` that came first, stays with that image.
 * The rest are the last image's. A blank value says nothing.
 * @param images - The images so far.
 * @param name - The property.
 * @param value - Its value.
 */
const ogImage = (images: OgImage[], name: string, value: string) => {
  if (value.trim() === "") {
    return;
  }

  const last = images.at(-1);
  const root = name === "og:image" || name === "og:image:url";

  const starts =
    last === undefined || (root && last.url !== undefined && last.url.trim() !== value.trim());

  const image = starts ? {} : last;

  if (image !== last) {
    images.push(image);
  }

  if (root) {
    image.url ??= value;
  } else if (name === "og:image:secure_url") {
    image.secure ??= value;
  } else if (name === "og:image:width") {
    image.width ??= value;
  } else if (name === "og:image:height") {
    image.height ??= value;
  }
};

/**
 * What a page says of itself in its title and its Open Graph and Twitter card tags, entities
 * decoded, which `HTMLRewriter` leaves as written.
 * @param bytes - The page's first bytes.
 * @param type - Its `Content-Type`.
 * @param link - The address it was read at, which its addresses are relative to.
 * @returns Its words and image, or nothing when it says nothing.
 */
export const readPage = async (
  bytes: Uint8Array,
  type: MIMEType,
  link: string
): Promise<PageWords | undefined> => {
  const meta = new Map<string, string>();
  // Each `og:image` starts an image, and the properties after it are that image's.
  const images: OgImage[] = [];
  let title: string | undefined;
  let titling: "before" | "in" | "after" = "before";
  let drawings = 0;
  // The first `<base href>` decides, and one that is no address leaves the page's own.
  let base: string | undefined;

  await new HTMLRewriter()
    .on("meta", {
      element: (tag) => {
        const key = (tag.getAttribute("property") ?? tag.getAttribute("name"))?.trim();
        const content = tag.getAttribute("content");

        if (key === undefined || key === "" || content === null) {
          return;
        }

        const name = key.toLowerCase();
        const value = decodeHTMLAttribute(content);

        if (name.startsWith("og:image")) {
          ogImage(images, name, value);
        } else if (!meta.has(name)) {
          meta.set(name, value);
        }
      },
    })
    // A `<title>` inside an SVG names the drawing, not the page.
    .on("svg", {
      element: (svg) => {
        if (!svg.selfClosing) {
          drawings += 1;
          svg.onEndTag(() => {
            drawings -= 1;
          });
        }
      },
    })
    .on("title", {
      element: (tag) => {
        if (titling === "before" && drawings === 0) {
          titling = "in";
          tag.onEndTag(() => {
            titling = "after";
          });
        }
      },
      text: (chunk) => {
        if (titling === "in") {
          title = (title ?? "") + chunk.text;
        }
      },
    })
    // Only the first `<base href>` counts, as in a browser.
    .on("base[href]", {
      element: (tag) => {
        base ??= httpAddress(decodeHTMLAttribute(tag.getAttribute("href") ?? ""), link) ?? link;
      },
    })
    .transform(new Response(decode(bytes, type, await metaEncoding(bytes))))
    .text();

  const first = (...keys: string[]) =>
    keys.map((key) => meta.get(key)?.trim()).find((value) => value !== undefined && value !== "");

  const relative = base ?? link;

  const addressOf = (each: OgImage) =>
    httpAddress(each.secure, relative) ?? httpAddress(each.url, relative);

  const og = images.find((each) => addressOf(each) !== undefined);

  const image =
    og === undefined
      ? httpAddress(first("twitter:image", "twitter:image:src"), relative)
      : addressOf(og);

  const width = pixels(og?.width);
  const height = pixels(og?.height);

  const words: PageWords = {
    description: tidy(
      first("og:description", "twitter:description", "description"),
      descriptionLimit
    ),
    image:
      image === undefined
        ? null
        : {
            link: image,
            size: width === undefined || height === undefined ? null : { height, width },
          },
    kind: "page",
    site: tidy(first("og:site_name"), titleLimit),
    title: tidy(first("og:title", "twitter:title") ?? decodeHTML(title ?? ""), titleLimit),
  };

  const said = [words.title, words.description, words.site, words.image].some(
    (part) => part !== null
  );

  return said ? words : undefined;
};

/**
 * The first lines of a plain text, without the blank ones it starts with.
 * @param bytes - Its first bytes.
 * @param type - Its `Content-Type`.
 * @returns The lines, or nothing when it is blank.
 */
export const readText = (bytes: Uint8Array, type: MIMEType) => {
  const lines = decode(bytes, type)
    .replaceAll(/\r\n?/gu, "\n")
    .replace(/^(?:[^\S\n]*\n)+/u, "")
    .split("\n")
    .slice(0, linesLimit)
    .join("\n")
    .trimEnd();

  // oxlint-disable-next-line typescript/no-misused-spread -- the limit counts code points, never half a surrogate pair.
  const kept = [...lines].slice(0, descriptionLimit).join("");

  return kept === "" ? undefined : kept;
};
