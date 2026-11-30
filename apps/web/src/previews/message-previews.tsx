/**
 * A Message's Previews, under its text, one for each of its first three distinct links
 * that has one, in its order, only while its Timeline shows Previews. Each is worked out
 * as the Message's row is drawn, and nothing stands in for one that is being worked out or
 * has none, so a Message with no Preview takes no room for them.
 *
 * @packageDocumentation
 */
import { useAtomValue } from "@effect/atom-react";
import type { ItemContent, TimelineItem } from "@iirc/api";
import { previewableLinksOf } from "@iirc/protocol/links";
import type { CSSProperties } from "react";

import { mediaHeightShown } from "../options/ui.ts";
import { previewsShownIn, startsCollapsedIn } from "./atoms.ts";
import { PreviewView, StartsCollapsed } from "./preview-view.tsx";
import { usePreview } from "./resolve.ts";

import styles from "./message-previews.module.css";

/**
 * The text of a Message, as its sender's Ircd confirmed it where it is ours.
 * @param content - The item's content.
 * @returns The text, or none for anything but a Message.
 */
const messageText = (content: ItemContent): string | undefined => {
  if (content._tag !== "Message") {
    return undefined;
  }

  const delivery = content.ours?.delivery;

  return delivery?._tag === "Confirmed" ? delivery.text : content.text;
};

/**
 * The custom property a Message's Previews draw their media's box from.
 * @param pixels - How tall media is drawn, in pixels.
 * @returns The style that sets it.
 */
const mediaStyle = (pixels: number): CSSProperties => {
  const style: Record<`--${string}`, string> = { "--preview-media-height": `${pixels}px` };

  return style;
};

/**
 * One link's Preview, or nothing.
 * @param props - The link.
 * @returns Its Preview, as a row.
 */
const LinkPreview = ({ link }: { readonly link: string }) => {
  const preview = usePreview(link);

  return preview === undefined ? null : (
    <li className={styles.row}>
      <PreviewView preview={preview} />
    </li>
  );
};

/**
 * The Previews of a Message's text, whatever its Timeline.
 * @param props - The text.
 * @returns Its Previews.
 */
export const LinkPreviews = ({ text }: { readonly text: string }) => {
  const mediaHeight = useAtomValue(mediaHeightShown);
  const links = previewableLinksOf(text);

  if (links.length === 0) {
    return null;
  }

  return (
    <ul aria-label="previews" className={styles.previews} style={mediaStyle(mediaHeight)}>
      {links.map((link) => (
        <LinkPreview key={link.href} link={link.href} />
      ))}
    </ul>
  );
};

/**
 * A Message's Previews, while its Timeline shows them, starting collapsed where it says.
 * @param props - The Message's item.
 * @returns Its Previews, or nothing.
 */
export const MessagePreviews = ({ item }: { readonly item: TimelineItem }) => {
  const shown = useAtomValue(previewsShownIn(item.timeline));
  const collapsed = useAtomValue(startsCollapsedIn(item.timeline));
  const text = messageText(item.content);

  return shown && text !== undefined ? (
    <StartsCollapsed value={collapsed}>
      <LinkPreviews text={text} />
    </StartsCollapsed>
  ) : null;
};
