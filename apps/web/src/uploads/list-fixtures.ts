/**
 * The Uploads view in every state, as scenes a stand-in Daemon plays, for the view's tests
 * and the development page: Uploads of each kind listed, more than a page, none, the first
 * page being read, failed, or never answered, Uploads off, the store not working, and the
 * gallery.
 *
 * @packageDocumentation
 */
import { Upload } from "@iirc/api";
import type { StorageHealth } from "@iirc/api";
import { Schema } from "effect";
import type { Types } from "effect";

import type { Scene } from "./stand-in.ts";

/**
 * An Upload, uploaded a day after the one before it.
 * @param index - Which.
 * @param upload - Its name, type, size, and whether it has a thumbnail and an expiry.
 * @returns It.
 */
const uploadOf = (
  index: number,
  {
    expires = true,
    name,
    size,
    thumbnail = false,
    type,
  }: {
    readonly name: string;
    readonly type: string;
    readonly size: number;
    readonly thumbnail?: boolean;
    readonly expires?: boolean;
  }
): Upload => {
  const id = `${"0123456789abcdef".slice(0, 14)}${String(index).padStart(2, "0")}`;
  const uploadedAt = 1_760_000_000_000 - index * 86_400_000;

  const encoded: Types.Mutable<typeof Upload.Encoded> = {
    hasThumbnail: thumbnail,
    id,
    link: `https://files.example.org/${id}/${name}`,
    name,
    size,
    type,
    uploadedAt,
  };

  if (expires) {
    encoded.expiresAt = uploadedAt + 30 * 86_400_000;
  }

  return Schema.decodeSync(Upload)(encoded);
};

/** One Upload of each kind, a name too long for its column, and one that never expires. */
const listed: readonly Upload[] = [
  uploadOf(0, { name: "holiday.jpg", size: 2_400_000, thumbnail: true, type: "image/jpeg" }),
  uploadOf(1, { name: "screen-recording.mp4", size: 48_200_000, type: "video/mp4" }),
  uploadOf(2, { name: "voice-note.ogg", size: 340_000, type: "audio/ogg" }),
  uploadOf(3, { name: "build.log", size: 12_800, type: "text/plain; charset=utf-8" }),
  uploadOf(4, { expires: false, name: "invoice.pdf", size: 96_000, type: "application/pdf" }),
  uploadOf(5, {
    name: "a-very-long-name-for-a-photo-taken-on-a-long-walk-by-the-sea-in-the-evening.png",
    size: 812,
    thumbnail: true,
    type: "image/png",
  }),
];

/** The store on disk, working. */
const working: StorageHealth = {
  probe: { _tag: "Reachable" },
  store: "disk",
  totalBytes: listed.reduce((total, one) => total + one.size, 0),
  uploadCount: listed.length,
};

/** One state of the view, as a stand-in Daemon plays it. */
export interface ListFixture {
  readonly name: string;
  readonly scene: Scene;
  /** Whether the gallery shows, rather than the table. */
  readonly gallery: boolean;
}

/** A scene that lists every Upload on one page, with the store working. */
const listing: Scene = { list: "Answers", pageSize: 100, storage: working, uploads: listed };

/** Every state, each with what it shows. */
export const listFixtures: readonly ListFixture[] = [
  { gallery: false, name: "listed", scene: listing },
  { gallery: false, name: "more than a page", scene: { ...listing, pageSize: 3 } },
  {
    gallery: false,
    name: "nothing uploaded",
    scene: { ...listing, storage: { ...working, totalBytes: 0, uploadCount: 0 }, uploads: [] },
  },
  { gallery: false, name: "loading", scene: { ...listing, list: "Stalls" } },
  { gallery: false, name: "failed", scene: { ...listing, list: "Fails" } },
  {
    gallery: false,
    name: "uploads off",
    // The daemon lists nothing while Uploads are off.
    scene: {
      ...listing,
      storage: { unsetOptions: ["storage.s3.bucket", "uploads.publicUrl"] },
      uploads: [],
    },
  },
  {
    gallery: false,
    name: "storage not working",
    scene: {
      ...listing,
      storage: {
        ...working,
        probe: { _tag: "Unreachable", reason: "The bucket refused the key." },
        store: "s3",
      },
    },
  },
  { gallery: true, name: "gallery", scene: listing },
];
