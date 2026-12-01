/**
 * How an Upload's bytes are answered, wherever they are served: at its link, by the link
 * listener, and on the API's own origin. Both answer through here, so the headers that stop
 * what is served from acting in a reader's browser are the same.
 *
 * @packageDocumentation
 */
import type { SafeName, UploadId } from "./contract.ts";
import { kindOfType } from "./kind.ts";
import type { ByteRange } from "./store.ts";
import { wantedOf } from "./wanted.ts";
import type { RequestHeaders } from "./wanted.ts";

/**
 * What every answer of an Upload carries: no sniffing, a sandbox with nothing allowed but
 * downloads, no referrer, and readable from any origin, since Chromium plays top-level
 * media under a sandbox only so, and the link listener reads no cookie to give away.
 */
export const safety = {
  "access-control-allow-origin": "*",
  "content-security-policy": "sandbox allow-downloads; default-src 'none'",
  "cross-origin-resource-policy": "cross-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
} as const;

/**
 * A `Content-Disposition` naming a file, as RFC 6266 says: an ASCII `filename` for old
 * readers, every other character `_`, and the name itself in `filename*`, as RFC 5987
 * encodes it.
 * @param inline - Whether it is shown in place, rather than downloaded.
 * @param name - The name.
 * @returns The header's value.
 */
const contentDisposition = (inline: boolean, name: string) => {
  const ascii = name.replaceAll(/[^\u0020-\u007E]|["\\]/gu, "_");

  const encoded = encodeURIComponent(name).replaceAll(
    /['()*]/gu,
    (character) => `%${character.codePointAt(0)?.toString(16).toUpperCase()}`
  );

  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
};

/** What of a file is served: its id, its one name, its type, and how many bytes it has. */
export interface ServedFile {
  readonly id: UploadId;
  readonly name: SafeName;
  readonly size: number;
  readonly type: string;
}

/** Which of the bytes an answer's body holds: all of them, one range, or none. */
export type Body =
  | { readonly _tag: "All" }
  | { readonly _tag: "Part"; readonly range: ByteRange }
  | { readonly _tag: "None" };

/** How a request for a file is answered, before any byte is read. */
export interface Answer {
  readonly status: 200 | 206 | 304 | 416;
  /** Every header but the body's type and length. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Body;
}

/**
 * How a `GET` or `HEAD` of a file is answered. Its entity tag is its id, and strong, as an
 * id's bytes never change. An `If-None-Match` holding it is `304`, one range is `206`, and
 * one past the end is `416`. A browser shows raster images, common audio and video, and
 * plain text in place, and downloads anything else.
 * @param request - The request's headers.
 * @param file - The file.
 * @returns The answer.
 */
export const answerOf = (request: RequestHeaders, file: ServedFile): Answer => {
  const tag = `"${file.id}"`;

  const headers = {
    ...safety,
    "accept-ranges": "bytes",
    "cache-control": "no-cache",
    "content-disposition": contentDisposition(kindOfType(file.type).inline, file.name),
    etag: tag,
  };

  const wanted = wantedOf(request, tag, file.size);

  if (wanted._tag === "Unchanged") {
    return { body: { _tag: "None" }, headers, status: 304 };
  }

  if (wanted._tag === "Unsatisfiable") {
    return {
      body: { _tag: "None" },
      headers: { ...headers, "content-range": `bytes */${file.size}` },
      status: 416,
    };
  }

  if (wanted._tag === "Whole") {
    return { body: { _tag: "All" }, headers, status: 200 };
  }

  const { end, start } = wanted;

  return {
    body: { _tag: "Part", range: { end, start } },
    headers: { ...headers, "content-range": `bytes ${start}-${end - 1}/${file.size}` },
    status: 206,
  };
};
