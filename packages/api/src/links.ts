/**
 * The Daemon's read of a link, on the wire: what it found at the link, never a Preview,
 * which a Frontend builds from it.
 *
 * @packageDocumentation
 */
import { Schema } from "effect";

import { Untrusted } from "./schemas.ts";

/** The link to read: any text, since one the Daemon cannot read answers `nothing`. */
export const LinkReadQuery = Schema.Struct({ link: Schema.String }).annotate({
  identifier: "LinkReadQuery",
});

/** A size in pixels, as a page stated it. */
const StatedSize = Schema.Struct({
  height: Schema.Int.check(Schema.isGreaterThan(0)),
  width: Schema.Int.check(Schema.isGreaterThan(0)),
}).annotate({ identifier: "StatedSize" });

/** An image a page names: its address, and its size where the page states one, or `null`. */
const PageImage = Schema.Struct({
  link: Untrusted,
  size: Schema.NullOr(StatedSize),
}).annotate({ identifier: "PageImage" });

/**
 * What the Daemon read at a link. `link` is the address the read ended at, after redirects.
 *
 * - `page`: what a page says of itself, each `null` where it says nothing, with at least one
 *   present.
 * - `media`: a link to an image, a video or a sound, told by its `Content-Type`, which is
 *   `type`, with its body unread.
 * - `text`: the first lines of a plain-text answer.
 * - `nothing`: anything else, including a link the Daemon refused, could not reach, or that
 *   failed.
 */
export const LinkRead = Schema.Union([
  Schema.Struct({
    description: Schema.NullOr(Untrusted),
    image: Schema.NullOr(PageImage),
    kind: Schema.Literal("page"),
    link: Untrusted,
    site: Schema.NullOr(Untrusted),
    title: Schema.NullOr(Untrusted),
  }),
  Schema.Struct({
    kind: Schema.Literal("media"),
    link: Untrusted,
    media: Schema.Literals(["image", "video", "audio"]),
    type: Untrusted,
  }),
  Schema.Struct({ kind: Schema.Literal("text"), lines: Untrusted, link: Untrusted }),
  Schema.Struct({ kind: Schema.Literal("nothing") }),
]).annotate({ identifier: "LinkRead" });

/** The decoded form of {@link LinkRead}. */
export type LinkRead = typeof LinkRead.Type;
