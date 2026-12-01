/**
 * iirc's own view, labelled `iirc`, which a Pane with nothing open shows: a banner, `iirc`
 * drawn in blocks with the Daemon's version under it, then the Tail's lines at the level
 * `ui.logs` names and above, oldest first, each its time, the span it was logged inside
 * and how long that had run, dimmer, its words, its fields, dimmer, and its cause. A line at Warn and above is drawn in the theme's colour for
 * danger. Everything a line holds is text, never markup. The banner stands above the oldest line and scrolls with
 * the lines, and the view stays at the latest line while the Owner is there, as a Timeline
 * does, by the scroller's reversed column. While no Network is configured, how to start
 * follows the banner.
 *
 * @packageDocumentation
 */
import { useAtomValue } from "@effect/atom-react";
import type { TailLine, TailSpan } from "@iirc/api";
import { contained } from "@iirc/frontend/render";
import { atLeast } from "@iirc/frontend/tail";
import { Duration } from "effect";
import { Atom } from "effect/reactivity";

import { listedNetworks, sidebarNetworks } from "../timelines/atoms.ts";
import { Time } from "../timelines/line.tsx";
import { tailShown, tailVersion } from "./atoms.ts";

import styles from "./tail-view.module.css";

/** `iirc`, in blocks, as the banner draws it. */
const art = [
  "██╗██╗██████╗  ██████╗",
  "██║██║██╔══██╗██╔════╝",
  "██║██║██████╔╝██║     ",
  "██║██║██╔══██╗██║     ",
  "██║██║██║  ██║╚██████╗",
  "╚═╝╚═╝╚═╝  ╚═╝ ╚═════╝",
].join("\n");

/** How to start, while no Network is configured. */
const hint =
  "Choose a conversation, or add a network with /network add <id> <host>[/port] [plain] <nick>. /set opens settings.";

/**
 * Whether no Network is configured, as the Network list read says: none until it is read,
 * and a Network removed with its Timelines kept is not one.
 */
const noNetworks = Atom.make(
  (get) => get(listedNetworks) && get(sidebarNetworks).every((network) => network.removed)
);

/**
 * How long a span had run, to the millisecond, such as `12ms` or `1s 234ms`, and under a
 * millisecond as `<1ms`.
 * @param span - The span.
 * @returns The text.
 */
export const durationText = (span: TailSpan): string =>
  span.duration < 1 ? "<1ms" : Duration.format(Duration.millis(Math.round(span.duration)));

/**
 * One line of the Tail.
 * @param props - The line.
 * @returns The line.
 */
export const TailLineView = ({ line }: { readonly line: TailLine }) => (
  <li
    className={styles.line}
    data-level={line.level}
    data-warning={atLeast(line.level, "Warn") ? "" : undefined}
  >
    <Time at={line.at} className={styles.time} />
    <span className={styles.text}>
      {line.span === undefined ? null : (
        <span className={styles.span}>
          <bdi>{contained(line.span.name)}</bdi> {durationText(line.span)}
        </span>
      )}
      <bdi className={styles.message}>{contained(line.message)}</bdi>
      {Object.entries(line.annotations).map(([name, value]) => (
        <bdi className={styles.annotation} key={name}>
          {contained(`${name}=${value}`)}
        </bdi>
      ))}
      {line.cause === undefined ? null : (
        <span className={styles.cause}>
          {/* A cause may run to several lines, as a trace does, each kept as a line. */}
          {line.cause.split("\n").map((part, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a cause's lines have no other name, and never move.
            <bdi className={styles.causeLine} key={index}>
              {contained(part)}
            </bdi>
          ))}
        </span>
      )}
    </span>
  </li>
);

/**
 * The view: the banner, how to start while no Network is configured, and the Tail.
 * @returns The view.
 */
export const TailView = () => {
  const version = useAtomValue(tailVersion);
  const lines = useAtomValue(tailShown);
  const none = useAtomValue(noNetworks);

  return (
    <section aria-label="logs" className={styles.view}>
      <div
        aria-label="Daemon logs"
        className={styles.scroller}
        role="log"
        // The log scrolls by keyboard, as any page does.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
      >
        <div className={styles.content}>
          <header className={styles.banner}>
            <h2 aria-label="iirc" className={styles.heading}>
              <pre aria-hidden className={styles.art}>
                {art}
              </pre>
            </h2>
            <p className={styles.version}>{version ?? "…"}</p>
          </header>
          {none ? <p className={styles.hint}>{hint}</p> : null}
          <ol className={styles.lines}>
            {lines.map((line) => (
              <TailLineView key={line.n} line={line} />
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
};
