/**
 * One Preview, drawn from the Preview alone: its words, then its media, with one control in
 * its top trailing corner that collapses it or expands it again.
 *
 * Media stands in a box of one size, whatever its own, so a Preview is as tall before
 * anything loads as after. Media is requested with no referrer, and a player's frame with
 * the page's origin alone, never its path. An image loads once it
 * is near the view, and a press opens it larger. An animated one waits for a press where the
 * device reduces motion or `ui.previews.animate` is off. A video or a sound asks for its
 * metadata alone until played, and a player is its poster under a play button, its frame
 * loaded only once pressed. A Preview starts collapsed where its Message says, through
 * `StartsCollapsed`, until the Owner expands it. A collapsed Preview keeps its words and
 * unmounts its media,
 * which stops whatever played.
 *
 * @packageDocumentation
 */
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { Image, Media, Player, Preview } from "@iirc/link-rules";
import { createContext, use, useState } from "react";
import { Button as AriaButton } from "react-aria-components";

import { animateShown } from "../options/ui.ts";
import { Icon } from "../ui/icon.tsx";
import { collapsedIn, collapsePreview } from "./atoms.ts";
import { Lightbox } from "./lightbox.tsx";
import { useReducedMotion } from "./reduced-motion.ts";

import styles from "./preview-view.module.css";

/** Whether a Preview the Owner neither collapsed nor expanded starts collapsed where it is drawn. */
export const StartsCollapsed = createContext(false);

/**
 * What a Preview is called: its title, or else the last part of its link's path, or else
 * the link.
 * @param preview - The Preview.
 * @returns Its name.
 */
const nameOf = (preview: Preview): string => {
  if (preview.words !== undefined) {
    return preview.words.title;
  }

  const path = URL.parse(preview.link)?.pathname ?? "";
  const last = path.slice(path.lastIndexOf("/") + 1);

  return last === "" ? preview.link : last;
};

/**
 * A play button in the middle of the box of what it plays.
 * @param props - What it says it plays, and what a press does.
 * @returns The button.
 */
const PlayButton = ({ label, onPlay }: { readonly label: string; readonly onPlay: () => void }) => (
  <AriaButton aria-label={label} className={styles.play} onPress={onPlay}>
    <Icon name="play" />
  </AriaButton>
);

/**
 * An image: drawn where it is, loaded once near the view, which a press opens larger. One
 * that moves waits for a press first where it must.
 * @param props - The image, what it is called, and the link it is a Preview of.
 * @returns The image.
 */
const ImageView = ({
  image,
  link,
  name,
}: {
  readonly image: Image;
  readonly link: string;
  readonly name: string;
}) => {
  const animate = useAtomValue(animateShown);
  const reducedMotion = useReducedMotion();
  const [played, setPlayed] = useState(false);

  if (image.animated && (reducedMotion || !animate) && !played) {
    return (
      <PlayButton
        label={`play ${name}`}
        onPlay={() => {
          setPlayed(true);
        }}
      />
    );
  }

  return (
    <Lightbox alt={name} link={link} src={image.src}>
      <AriaButton aria-label={`enlarge ${name}`} className={styles.press}>
        <img
          alt={name}
          className={styles.fill}
          decoding="async"
          loading="lazy"
          referrerPolicy="no-referrer"
          src={image.src}
        />
      </AriaButton>
    </Lightbox>
  );
};

/**
 * A player: its poster under a play button, and its frame only once pressed.
 *
 * The frame is sent the page's origin as its referrer, never its path, where everything
 * else is sent none: YouTube refuses to play a frame sent no referrer at all, as Error 153
 * "Video player configuration error", whatever `origin` or `widget_referrer` it is given.
 * @param props - The player, and what it is called.
 * @returns The player.
 */
const PlayerView = ({ name, player }: { readonly name: string; readonly player: Player }) => {
  const [playing, setPlaying] = useState(false);

  if (playing) {
    return (
      <iframe
        allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
        allowFullScreen
        className={styles.fill}
        referrerPolicy="strict-origin-when-cross-origin"
        // oxlint-disable-next-line react/iframe-missing-sandbox -- a player is another site's, which the page's frame-src limits, so its own origin gives it nothing of ours, and it needs both to play
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
        src={player.frame}
        title={name}
      />
    );
  }

  return (
    <>
      {player.poster === undefined ? null : (
        <img
          alt=""
          className={styles.fill}
          decoding="async"
          loading="lazy"
          referrerPolicy="no-referrer"
          src={player.poster}
        />
      )}
      <PlayButton
        label={`play ${name}`}
        onPlay={() => {
          setPlaying(true);
        }}
      />
    </>
  );
};

/**
 * A Preview's media, in its box.
 * @param props - The media, what it is called, and the link it is a Preview of.
 * @returns The box and what it holds.
 */
const MediaView = ({
  link,
  media,
  name,
}: {
  readonly link: string;
  readonly media: Media;
  readonly name: string;
}) => {
  switch (media._tag) {
    case "Image": {
      return (
        <div className={styles.box} data-media="image">
          <ImageView image={media} link={link} name={name} />
        </div>
      );
    }

    case "Video": {
      return (
        <div className={styles.box} data-media="video">
          {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- a stranger's video carries no captions to offer */}
          <video
            aria-label={name}
            className={styles.fill}
            controls
            playsInline
            poster={media.poster}
            preload="metadata"
            src={media.src}
          />
        </div>
      );
    }

    case "Sound": {
      return (
        <div className={styles.sound} data-media="sound">
          {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- a stranger's sound carries no captions to offer */}
          <audio
            aria-label={name}
            className={styles.audio}
            controls
            preload="metadata"
            src={media.src}
          />
        </div>
      );
    }

    case "Player": {
      return (
        <div className={styles.box} data-media="player">
          <PlayerView name={name} player={media} />
        </div>
      );
    }

    default: {
      return media satisfies never;
    }
  }
};

/**
 * One Preview.
 * @param props - The Preview.
 * @returns It.
 */
export const PreviewView = ({ preview }: { readonly preview: Preview }) => {
  const collapsed = useAtomValue(collapsedIn(preview.link)) ?? use(StartsCollapsed);
  const collapse = useAtomSet(collapsePreview);
  const { media, words } = preview;
  const name = nameOf(preview);

  return (
    <div
      className={styles.preview}
      data-collapsed={collapsed || undefined}
      data-words={words === undefined ? undefined : true}
    >
      <AriaButton
        aria-expanded={!collapsed}
        aria-label={`preview of ${name}`}
        className={styles.collapse}
        onPress={() => {
          collapse({ collapsed: !collapsed, link: preview.link });
        }}
      >
        <Icon name={collapsed ? "unfold" : "fold"} />
      </AriaButton>
      {words === undefined ? null : (
        <div className={styles.words}>
          <span className={styles.title}>{words.title}</span>
          {words.description === undefined ? null : (
            <span className={styles.description}>{words.description}</span>
          )}
          {words.site === undefined ? null : <span className={styles.site}>{words.site}</span>}
        </div>
      )}
      {collapsed && words === undefined ? <span className={styles.name}>{name}</span> : null}
      {collapsed || media === undefined ? null : (
        <MediaView link={preview.link} media={media} name={name} />
      )}
    </div>
  );
};
