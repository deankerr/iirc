/**
 * The composer under the Panes, the focused Pane's Timeline's or, with none open, one where
 * commands that need no Timeline are typed: a prompt naming where it is, and a textarea.
 * Enter sends, or begins a new line, as `ui.input.enter` says, and the other is Enter with a
 * modifier; where Enter begins a new line a button sends too, as a phone's keyboard has no
 * modifier. Up and Down recall what was sent from the first and last lines. What it can
 * complete is listed above it, a listbox it owns while the textarea keeps the focus: as a
 * draft that starts with `/` is typed, or on Tab for anything else, a nick at the start of
 * a line followed by `ui.input.nickSuffix`. Tab and the arrows move through it while it is open. Spelling is checked as
 * `ui.input.spellcheck` says. What a draft answers is shown dim above its line, cut to the line,
 * with a button that drops it. Escape lets go of an error or a confirmation, or, with
 * neither, of what the draft answers, or, with none, closes what stands in front of the focused Pane's Timeline, the options, the
 * search, or a Direct Message not yet begun, or with nothing in front, puts its Lookup card
 * away. Over a command started from a key, which set a draft aside, Escape puts the command
 * away and brings the draft back, whatever else is shown. Files pasted, dropped on it, picked, or photographed are uploaded, each link going
 * where the caret was. What it says goes through the command registry in the core, and the
 * runtime carries it out.
 *
 * @packageDocumentation
 */
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { typesCredential } from "@iirc/frontend/commands";
import type { CommandContext } from "@iirc/frontend/commands";
import { completes } from "@iirc/frontend/completion";
import type { Candidate, List } from "@iirc/frontend/completion";
import { linesOf, placeOfDraft } from "@iirc/frontend/composer";
import type { Answering, Offer, Place } from "@iirc/frontend/composer";
import { fontDescription, networkDescription, themeDescription } from "@iirc/frontend/entries";
import { keyInList, listedFlags } from "@iirc/frontend/format-list";
import type { Highlight } from "@iirc/frontend/format-list";
import {
  backgroundName,
  colourChoices,
  colouredStyle,
  colourName,
  flagOn,
  hasFormatting,
  linesIn,
  pendingWords,
  runsIn,
  plainOf,
} from "@iirc/frontend/formatting";
import type { Format, Pending } from "@iirc/frontend/formatting";
import { chordsFor, enterPressed, sendChord, showChord } from "@iirc/frontend/keymap";
import { quotedOf } from "@iirc/frontend/render";
import type { Colour, Style } from "@iirc/frontend/render";
import { runColours } from "@iirc/frontend/theme";
import { Atom } from "effect/reactivity";
import type { ClipboardEvent, DragEvent, KeyboardEvent, ReactNode, RefObject } from "react";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { keyOf } from "../keys/press.ts";
import { keymapState, platform } from "../keys/state.ts";
import { dismissCard } from "../lookup/atoms.ts";
import { closeOptions, closeUploads, mainView } from "../options/atoms.ts";
import { enterShown, spellcheckShown, uiInEffect } from "../options/ui.ts";
import { focusedId, paneNumber } from "../panes/atoms.ts";
import { closeSearch } from "../search/atoms.ts";
import { drawnTheme } from "../theme/atoms.ts";
import { draftInFaces } from "../theme/fonts.ts";
import { closeDraft, openTimeline, sidebarNetworks } from "../timelines/atoms.ts";
import { Nick } from "../timelines/line.tsx";
import { Button, IconButton } from "../ui/button.tsx";
import { PendingUploads } from "../uploads/pending-uploads.tsx";
import { caretAsked } from "../uploads/state.ts";
import { addFiles } from "../uploads/uploading.ts";
import {
  commandContext,
  composerFocus,
  confirmSend,
  dismiss,
  draft as draftAtom,
  dropReply,
  formatChoiceAt,
  formatChosen,
  formatDismissed,
  formatMoved,
  perform,
  recall,
  restoreDraft,
  send,
  takeUp,
} from "./atoms.ts";
import { completionState } from "./completion-state.ts";
import { completionShown, escapeCompletion, moved, pick, tab, typed } from "./completion.ts";
import { composerPreview } from "./composer-state.ts";

import styles from "./composer.module.css";
import draftStyles from "./draft.module.css";

/**
 * What a notice's button says.
 * @param offer - What it offers.
 * @returns Its label.
 */
const offerLabel = (offer: Offer) => {
  if (offer._tag === "CheckAgain") {
    return "check again";
  }

  return offer.intent === undefined ? "send the rest" : "send again";
};

/**
 * Whether Self is away on a Network, as the Ircd confirmed it, said quietly beside the
 * prompt, with the message as its title.
 * @param props - The Network, if any.
 * @returns The mark, or nothing while Self is not known to be away.
 */
const AwayMark = ({ network }: { readonly network: string | undefined }) => {
  const networks = useAtomValue(sidebarNetworks);
  const away = networks.find((one) => one.network === network)?.away;

  if (away?._tag !== "Away") {
    return null;
  }

  return (
    <span
      className={styles.away}
      title={away.message === "" ? "You are away" : `You are away: ${away.message}`}
    >
      (away)
    </span>
  );
};

/**
 * The way to start a command from a touch screen, which has no keys to start one with,
 * beside the composer: it does what Mod+Shift+P does, starting `/` with the list open.
 * Elsewhere the keys do, and the button is not drawn.
 * @returns The button.
 */
const CommandButton = () => {
  const start = useAtomSet(perform);
  const keymap = useAtomValue(keymapState);
  const keys = chordsFor(keymap, "input.focus", "/").map((chord) => showChord(chord, platform));

  return (
    <IconButton
      className={styles.command}
      icon="command"
      keys={keys.length === 0 ? undefined : keys.join(" ")}
      label="start a command"
      onPress={() => {
        start([{ _tag: "StartCommand", text: "/" }]);
      }}
      size="small"
    />
  );
};

/**
 * What a draft answers, dim, above its line: who said it, as a reply shows it, and its
 * text, cut to the line, with a button that drops it.
 * @param props - What it answers, its id for the textarea to be described by, and what drops it.
 * @returns The line.
 */
const AnsweringLine = ({
  answering,
  id,
  onDrop,
}: {
  readonly answering: Answering;
  readonly id: string;
  readonly onDrop: () => void;
}) => {
  const quoted = quotedOf(answering.message);
  const nick = <Nick colour={quoted.colour} nick={quoted.nick} />;

  return (
    <div
      aria-label={`Replying to ${quoted.nick}`}
      className={styles.answering}
      id={id}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a quotation and the button that drops it, named together, which no element of HTML is.
      role="group"
    >
      <span className={styles.quote}>
        <span aria-hidden>{"\u21B3"}</span> {quoted.kind === "Action" ? <>* {nick}</> : null}
        {quoted.kind === "Notice" ? <>-{nick}-</> : null}
        {quoted.kind === "Privmsg" ? <>{nick}:</> : null} <bdi>{quoted.text}</bdi>
      </span>
      <IconButton icon="close" keys="Esc" label="stop replying" onPress={onDrop} size="small" />
    </div>
  );
};

/**
 * Whether a drag carries files, rather than text or a link.
 * @param event - The drag.
 * @returns Whether it does.
 */
const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

/**
 * The ways to add files to the composer beside the drop and the paste: a picker of several
 * files, and, where the button that starts a command shows, as on a phone, the camera.
 * @param props - What adding files does.
 * @returns The buttons, and the inputs they open.
 */
const FileButtons = ({ add }: { readonly add: (files: readonly File[]) => void }) => {
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);

  // A file input holds what was chosen until it is cleared, so choosing the same file
  // again would change nothing.
  const chosen = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];

    input.value = "";
    add(files);
  };

  return (
    <>
      <input
        aria-label="Files to upload"
        className={styles.files}
        multiple
        onChange={(event) => {
          chosen(event.currentTarget);
        }}
        ref={picker}
        tabIndex={-1}
        type="file"
      />
      <input
        accept="image/*"
        aria-label="Photo to upload"
        capture="environment"
        className={styles.files}
        onChange={(event) => {
          chosen(event.currentTarget);
        }}
        ref={camera}
        tabIndex={-1}
        type="file"
      />
      <IconButton
        icon="attach"
        label="upload files"
        onPress={() => {
          picker.current?.click();
        }}
        size="small"
      />
      <IconButton
        className={styles.camera}
        icon="camera"
        label="take a photo"
        onPress={() => {
          camera.current?.click();
        }}
        size="small"
      />
    </>
  );
};

/**
 * Whether the browser's selection says where an edit of this kind is: not for an undo or a
 * redo, a drag, or a spelling correction, which edit elsewhere than the selection.
 * @param inputType - The kind of edit, as `beforeinput` names it.
 * @returns Whether it does.
 */
const atSelection = (inputType: string) =>
  !inputType.startsWith("history") &&
  !inputType.endsWith("Drop") &&
  !inputType.endsWith("Drag") &&
  inputType !== "insertReplacementText";

/** Why nothing can be said where the composer is: above it, and in it before anything is typed. */
interface Sayable {
  readonly offline: string | undefined;
  readonly placeholder: string | undefined;
}

/**
 * Why nothing can be said where the composer is, if it cannot: its Network is not
 * connected, said above it once that is known, or was removed, said in it before anything
 * is typed, while commands still run there.
 * @param context - The context commands are judged in.
 * @returns What is said above it, and in it.
 */
const sayable = (context: CommandContext): Sayable => {
  const { draft, focus, session } = context;

  if (focus?.removed === true) {
    return {
      offline: undefined,
      placeholder: `${focus.network} was removed, so you can't send messages here.`,
    };
  }

  const network = focus?.network ?? draft?.network;

  return {
    offline:
      network === undefined || session !== false
        ? undefined
        : `${network} is not connected, so you can't send there now.`,
    placeholder: undefined,
  };
};

/**
 * The id of a candidate in a composer's list.
 * @param list - The list's id.
 * @param index - The candidate's index.
 * @returns Its id.
 */
const optionId = (list: string, index: number) => `${list}-${index}`;

/** What a Timeline is, in a few words. */
const kinds = { Channel: "channel", Direct: "direct message", Network: "network" } as const;

/**
 * What a candidate says beyond its name, dim: a command's usage,
 * what it does, and the keys bound to it; a Timeline's kind and Network; whether a theme
 * is built in or imported and in effect; whether a font is in effect; and what choosing a
 * Network removes or drops. A word or an emoji says nothing more.
 * @param props - The candidate.
 * @returns Its cells, after its name.
 */
const About = ({ candidate }: { readonly candidate: Candidate }) => {
  switch (candidate._tag) {
    case "Command": {
      return (
        <>
          <span className={styles.usage}>{candidate.takes}</span>
          <span className={styles.description}>{candidate.description}</span>
          {candidate.chords.length === 0 ? null : (
            <kbd className={styles.keys}>
              {candidate.chords.map((chord) => showChord(chord, platform)).join(" ")}
            </kbd>
          )}
        </>
      );
    }

    case "Timeline": {
      return (
        <span className={styles.detail}>
          {kinds[candidate.kind]} on {candidate.network}
        </span>
      );
    }

    case "Theme": {
      return (
        <span className={styles.detail}>
          {candidate.current
            ? `${themeDescription(candidate)}, current`
            : themeDescription(candidate)}
        </span>
      );
    }

    case "Font": {
      return (
        <span className={styles.detail}>
          {candidate.current
            ? `${fontDescription(candidate.name)}, current`
            : fontDescription(candidate.name)}
        </span>
      );
    }

    case "Network": {
      return <span className={styles.detail}>{networkDescription(candidate)}</span>;
    }

    case "Alias": {
      return <span className={styles.description}>{candidate.line}</span>;
    }

    case "Word":
    case "Emoji": {
      return null;
    }

    default: {
      return candidate satisfies never;
    }
  }
};

/**
 * What the composer can complete, listed above it: each candidate's name, and what it is,
 * a command's usage, description, and keys among it, the one highlighted kept in view. The textarea keeps the focus,
 * so a press writes a candidate in without taking it.
 * @param props - The list, its id, and what picking one does.
 * @returns The listbox.
 */
const Completions = ({
  id,
  list,
  onPick,
}: {
  readonly id: string;
  readonly list: List;
  readonly onPick: (index: number) => void;
}) => {
  const element = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (list.highlighted !== undefined) {
      element.current
        ?.querySelector(`#${CSS.escape(optionId(id, list.highlighted))}`)
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }, [id, list.highlighted]);

  return (
    <div
      aria-label="Completions"
      className={styles.list}
      id={id}
      ref={element}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a listbox the textarea controls and keeps the focus from, which neither a select nor a datalist is.
      role="listbox"
    >
      {list.candidates.map((candidate, index) => (
        // The textarea takes the keys, and keeps the focus through a press.
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
        <div
          aria-selected={index === list.highlighted}
          className={styles.option}
          id={optionId(id, index)}
          // A candidate's place in the list is what tells two apart.
          // oxlint-disable-next-line react/no-array-index-key
          key={index}
          onClick={() => {
            onPick(index);
          }}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an option of that listbox.
          role="option"
          // Pressed, never focused: the textarea keeps the focus.
          tabIndex={-1}
        >
          {candidate._tag === "Emoji" ? (
            <bdi className={`${styles.candidate} ${styles.whole}`}>
              {candidate.emoji} {candidate.name}
            </bdi>
          ) : (
            <bdi className={styles.candidate}>{candidate.name}</bdi>
          )}
          <About candidate={candidate} />
        </div>
      ))}
    </div>
  );
};

/**
 * What the textarea says of the list it controls, while one is open: its id, and the
 * option highlighted, which a screen reader names as it moves.
 * @param shown - The list's id and the option highlighted, while one is open.
 * @returns The attributes.
 */
const controlling = (
  shown: { readonly id: string; readonly active: string | undefined } | undefined
) => ({
  "aria-activedescendant": shown?.active,
  "aria-autocomplete": "list" as const,
  "aria-controls": shown?.id,
});

/**
 * The id of an item of the formatting list.
 * @param list - The list's id.
 * @param highlight - Where the item is.
 * @returns Its id.
 */
const itemId = (list: string, { column, row }: Highlight) => `${list}-${row}-${column}`;

/**
 * Which list the textarea controls while one is open: the formatting list, or else what it
 * can complete.
 * @param choosing - The formatting list, if it is open.
 * @param formatsId - Its id.
 * @param list - What it can complete, if listed.
 * @param listId - That list's id.
 * @returns The list's id and the option highlighted, or none.
 */
const controlled = (
  choosing: { readonly highlighted: Highlight } | undefined,
  formatsId: string,
  list: List | undefined,
  listId: string
) => {
  if (choosing !== undefined) {
    return { active: itemId(formatsId, choosing.highlighted), id: formatsId };
  }

  return list === undefined
    ? undefined
    : {
        active: list.highlighted === undefined ? undefined : optionId(listId, list.highlighted),
        id: listId,
      };
};

/**
 * The textarea's classes: over a backdrop, while the draft holds formatting, it draws only
 * its caret and selection.
 * @param text - The draft's text.
 * @returns The classes.
 */
const inputClass = (text: string) =>
  hasFormatting(text) ? `${styles.input} ${styles.inked}` : styles.input;

/**
 * A style chosen at the caret with nothing selected, said quietly beside the prompt, so a
 * key pressed is seen to have done something before anything is typed.
 * @param props - What it changes, in words, and its id, which describes the textarea.
 * @returns The words, or nothing while nothing is pending.
 */
const PendingMark = ({ id, words }: { readonly id: string; readonly words: readonly string[] }) =>
  words.length === 0 ? null : (
    <span className={styles.pending} data-composer-pending="" id={id}>
      {words.join(" ")}
    </span>
  );

/**
 * Whether the draft is drawn in the font's own faces, by the font drawn: the one the
 * Composer's list highlights, while one is highlighted, else the one in effect.
 */
const inFaces = Atom.make((get) => {
  const listed = get(composerPreview);

  return draftInFaces((listed?._tag === "Font" ? listed.font : undefined) ?? get(uiInEffect).font);
});

/**
 * The classes of a run of the draft, from the draft's own styles.
 * @param style - Its style.
 * @returns The class names.
 */
const draftClasses = (style: Style) => {
  const flags: readonly (readonly [boolean, string])[] = [
    [style.bold, draftStyles.bold],
    [style.italic, draftStyles.italic],
    [style.underline, draftStyles.underline],
    [style.strikethrough, draftStyles.strikethrough],
    [style.monospace, draftStyles.monospace],
  ];

  return flags.flatMap(([on, name]) => (on ? [name] : [])).join(" ");
};

/**
 * One line of the draft, each run a text node in a span whose classes say its style, its
 * characters exactly as the textarea holds them, with its colours as a Timeline draws them,
 * reverse among them.
 * @param props - The line, as it is sent.
 * @returns Its runs.
 */
const DraftLine = ({ line }: { readonly line: string }) => {
  const theme = useAtomValue(drawnTheme);

  return runsIn(line).map((run, index) => (
    // The runs of one line never move, so their order is their identity.
    // oxlint-disable-next-line react/no-array-index-key
    <span className={draftClasses(run.style)} key={index} style={runColours(run.style, theme)}>
      {run.text}
    </span>
  ));
};

/**
 * The draft, line by line, as each line is sent, behind the textarea, whose own text is not
 * drawn, so the two lie over each other. A space of no width ends it, so a last line with
 * nothing on it is a line here too, as in the textarea.
 * @param props - The draft's text.
 * @returns Its lines.
 */
const DraftDrawn = ({ text }: { readonly text: string }) => (
  <>
    {linesIn(text).map((line, index) => (
      // A line's place is what tells two apart.
      // oxlint-disable-next-line react/no-array-index-key
      <Fragment key={index}>
        {index === 0 ? null : "\n"}
        <DraftLine line={line} />
      </Fragment>
    ))}
    {"\u200B"}
  </>
);

/**
 * The draft drawn behind the textarea while it holds formatting, and nothing otherwise: in
 * the font's own faces in a font named as monospace, and elsewhere with marks that leave
 * every letter where the textarea puts it.
 * @param props - The draft's text, and the element's ref, which scrolls with the textarea.
 * @returns The backdrop.
 */
const Backdrop = ({
  backdrop,
  text,
}: {
  readonly backdrop: RefObject<HTMLDivElement | null>;
  readonly text: string;
}) => {
  const faces = useAtomValue(inFaces);

  return hasFormatting(text) ? (
    <div
      aria-hidden="true"
      className={`${styles.backdrop} ${faces ? draftStyles.faces : draftStyles.marks}`}
      data-composer-backdrop=""
      ref={backdrop}
    >
      <DraftDrawn text={text} />
    </div>
  ) : null;
};

/**
 * A row of the formatting list's colours, the default and the sixteen, for the text or for
 * its background, its name shown before it and said by a screen reader, each swatch drawn as
 * a Timeline draws a run in that colour or over that background.
 * @param props - The list's id, the row's place and name, what it puts over the text, whether
 * a swatch is highlighted, and what picking does.
 * @returns The row.
 */
const ColourRow = ({
  format,
  id,
  lit,
  name,
  onPick,
  row,
}: {
  readonly format: "Colour" | "Background";
  readonly id: string;
  readonly lit: (column: number) => boolean;
  readonly name: string;
  readonly onPick: (format: Format) => void;
  readonly row: number;
}) => {
  const theme = useAtomValue(drawnTheme);
  const nameId = `${id}-${row}-name`;
  const named = format === "Colour" ? colourName : backgroundName;

  // Each swatch is the colour as a run is drawn in it: as its text, or as its background.
  const fill = (colour: Colour | undefined) =>
    format === "Colour"
      ? runColours(colouredStyle(colour), theme).color
      : runColours({ ...colouredStyle(undefined), background: colour }, theme).backgroundColor;

  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a row of that listbox.
    <div aria-labelledby={nameId} className={styles.row} role="group">
      <span className={styles.rowName} id={nameId}>
        {name}
      </span>
      {colourChoices.map((colour, column) => (
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
        <div
          aria-label={named(colour)}
          aria-selected={lit(column)}
          className={styles.swatch}
          id={itemId(id, { column, row })}
          // oxlint-disable-next-line react/no-array-index-key
          key={column}
          onClick={() => {
            onPick({ _tag: format, colour });
          }}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an option of that listbox.
          role="option"
          style={{ backgroundColor: fill(colour) }}
          tabIndex={-1}
          title={named(colour)}
        >
          {colour === undefined ? "A" : null}
        </div>
      ))}
    </div>
  );
};

/**
 * The formatting list over the composer's selection, or what is typed next: a row of the
 * formats, each its letter drawn in it and marked while the range has it, and a row each of
 * the default and the sixteen colours for the text and for its background. The
 * textarea keeps the focus and its keys, as it does from the completion list.
 * @param props - The list's id, the draft and the list open over it, and what picking does.
 * @returns The listbox.
 */
const FormatList = ({
  choosing,
  id,
  onPick,
  text,
  typing,
}: {
  readonly choosing:
    | { readonly start: number; readonly end: number; readonly highlighted: Highlight }
    | undefined;
  readonly id: string;
  readonly onPick: (format: Format) => void;
  readonly text: string;
  readonly typing: Pending | undefined;
}) => {
  const theme = useAtomValue(drawnTheme);

  if (choosing === undefined) {
    return null;
  }

  const { end, highlighted, start } = choosing;

  const lit = (row: number, column: number) =>
    highlighted.row === row && highlighted.column === column;

  return (
    <div
      aria-label="Formatting"
      className={styles.formats}
      id={id}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a listbox the textarea controls and keeps the focus from, as the completion list is.
      role="listbox"
    >
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a row of that listbox. */}
      <div aria-label="Formats" className={styles.row} role="group">
        {listedFlags.map(({ flag, letter, name }, column) => {
          const on = flagOn(text, typing, start, end, flag);
          const style = { ...colouredStyle(undefined), [flag]: true };

          return (
            // The textarea takes the keys, and keeps the focus through a press.
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
            <div
              aria-label={on ? `${name}, on` : name}
              aria-selected={lit(0, column)}
              className={styles.toggle}
              data-on={on ? "" : undefined}
              id={itemId(id, { column, row: 0 })}
              key={flag}
              onClick={() => {
                onPick({ _tag: "Toggle", flag });
              }}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an option of that listbox.
              role="option"
              tabIndex={-1}
              title={on ? `${name}, on` : name}
            >
              <span data-flag={flag} style={runColours(style, theme)}>
                {letter}
              </span>
            </div>
          );
        })}
      </div>
      <ColourRow
        format="Colour"
        id={id}
        lit={(column) => lit(1, column)}
        name="text colors"
        onPick={onPick}
        row={1}
      />
      <ColourRow
        format="Background"
        id={id}
        lit={(column) => lit(2, column)}
        name="backgrounds"
        onPick={onPick}
        row={2}
      />
    </div>
  );
};

/**
 * What describes the textarea: the ids of what is shown above it.
 * @param shown - Each part, whether it is shown, and its id.
 * @returns The ids, or nothing.
 */
const describedByOf = (shown: readonly (readonly [boolean, string])[]) => {
  const ids = shown.flatMap(([present, id]) => (present ? [id] : []));

  return ids.length === 0 ? undefined : ids.join(" ");
};

/**
 * The composer of one Timeline, or the one under no Timeline.
 * @param props - Where it is, the name its prompt shows, and what stands before the prompt.
 * @returns The composer.
 */
const Composer = ({
  before,
  name,
  number,
  timeline,
}: {
  readonly timeline: Place;
  readonly name: string;
  readonly number: number | undefined;
  readonly before: ReactNode;
}) => {
  const draft = useAtomValue(draftAtom(timeline));
  const context = useAtomValue(commandContext);
  const completion = useAtomValue(completionState);
  const setText = useAtomSet(typed);
  const complete = useAtomSet(tab);
  const restore = useAtomSet(escapeCompletion);
  const pickNow = useAtomSet(pick);
  const moveNow = useAtomSet(moved);
  const { list, owned, said } = useAtomValue(completionShown(timeline));
  const recallOne = useAtomSet(recall);
  const dismissNow = useAtomSet(dismiss);
  const restoreNow = useAtomSet(restoreDraft);
  const dropNow = useAtomSet(dropReply);
  const sendNow = useAtomSet(send);
  const confirmNow = useAtomSet(confirmSend);
  const again = useAtomSet(takeUp);
  const addNow = useAtomSet(addFiles);
  const caretWanted = useAtomValue(caretAsked);
  const caretSeen = useRef(caretWanted.asked);
  const [dropping, setDropping] = useState(false);
  const closeCard = useAtomSet(dismissCard);
  const closeTheDraft = useAtomSet(closeDraft);
  const closeTheOptions = useAtomSet(closeOptions);
  const closeTheSearch = useAtomSet(closeSearch);
  const closeTheUploads = useAtomSet(closeUploads);
  const main = useAtomValue(mainView);
  const pane = useAtomValue(focusedId);
  const focusAsked = useAtomValue(composerFocus);
  const enter = useAtomValue(enterShown);
  const spellcheck = useAtomValue(spellcheckShown);
  const sendKeys = showChord(sendChord(enter), platform);
  const input = useRef<HTMLTextAreaElement>(null);
  // Where the selection began just before the Owner's edit, read as the browser is about to
  // make it, so the files' anchors follow the edit made and not a guess at it.
  const selectedFrom = useRef<number | undefined>(undefined);
  const focusSeen = useRef(focusAsked);
  const appliedSeen = useRef(completion.applied);
  const id = useId();
  const noticeId = `${id}-notice`;
  const hintId = `${id}-hint`;
  const answeringId = `${id}-answering`;
  const listId = `${id}-list`;
  const formatsId = `${id}-formats`;
  const pendingId = `${id}-pending`;
  const { answering, confirming, notice } = draft;
  // What the Owner sees and edits: the draft without its codes, which the backdrop draws.
  const shown = plainOf(draft.text);
  const pending = pendingWords(draft.text, draft.typing);
  const choosing = useAtomValue(formatChoiceAt(timeline));
  const moveFormat = useAtomSet(formatMoved);
  const chooseFormat = useAtomSet(formatChosen);
  const dismissFormats = useAtomSet(formatDismissed);
  const backdrop = useRef<HTMLDivElement>(null);

  // The backdrop scrolls with the textarea, once its text is drawn.
  useLayoutEffect(() => {
    if (backdrop.current !== null && input.current !== null) {
      backdrop.current.scrollTop = input.current.scrollTop;
    }
  });
  // Whether a list is shown and whether completion owns the keys are one: what the core says.

  // Each time the composer is asked to take focus, after it mounted, the caret goes to the
  // end of its draft, which may have just been replaced.
  useEffect(() => {
    if (focusAsked === focusSeen.current) {
      return;
    }

    focusSeen.current = focusAsked;
    const element = input.current;

    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  }, [focusAsked]);

  // Each time completion changes the text, the caret goes where it says, once the new text
  // is in the textarea: after the candidate, or back where it was on Escape.
  useLayoutEffect(() => {
    const { applied, caret } = completion;

    if (applied === appliedSeen.current) {
      return;
    }

    appliedSeen.current = applied;
    input.current?.setSelectionRange(caret, caret);
  }, [completion]);

  useEffect(() => {
    const element = input.current;

    const before = (event: InputEvent) => {
      selectedFrom.current =
        element !== null && atSelection(event.inputType) ? element.selectionStart : undefined;
    };

    element?.addEventListener("beforeinput", before);

    return () => {
      element?.removeEventListener("beforeinput", before);
    };
  }, []);

  // Each time the caret moves without typing, as an arrow, Home, or a click moves it,
  // completion is told, and lets go of a list it left the caret elsewhere for.
  useEffect(() => {
    const changed = () => {
      const element = input.current;

      // A selection anywhere else, such as a drag across a Timeline, moves no caret here.
      if (element !== null && document.activeElement === element) {
        moveNow({
          end: element.selectionEnd,
          place: timeline,
          start: element.selectionStart,
          text: element.value,
        });
      }
    };

    document.addEventListener("selectionchange", changed);

    return () => {
      document.removeEventListener("selectionchange", changed);
    };
  }, [moveNow, timeline]);

  // Each time a link goes into the draft while the Owner writes in it, the selection goes
  // where the core says, both its ends, once the new text is in the textarea.
  useLayoutEffect(() => {
    if (caretWanted.asked === caretSeen.current) {
      return;
    }

    caretSeen.current = caretWanted.asked;
    const { direction, end, start } = caretWanted.selection;

    input.current?.setSelectionRange(start, end, direction);
  }, [caretWanted]);

  /**
   * Adds files to this composer, their links to go where the caret is now.
   * @param files - The files.
   */
  const add = (files: readonly File[]) => {
    if (files.length > 0) {
      addNow({
        anchor: input.current?.selectionStart ?? shown.length,
        files,
        place: timeline,
        text: shown,
      });
    }
  };

  // A paste of files uploads them, and one of text alone is the textarea's own.
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];

    if (files.length > 0) {
      event.preventDefault();
      add(files);
    }
  };

  const onDragOver = (event: DragEvent) => {
    if (carriesFiles(event)) {
      event.preventDefault();
      setDropping(true);
    }
  };

  const onDrop = (event: DragEvent) => {
    setDropping(false);

    if (carriesFiles(event)) {
      event.preventDefault();
      add([...event.dataTransfer.files]);
    }
  };

  const network = context.focus?.network ?? context.draft?.network;
  const { offline, placeholder } = sayable(context);

  /**
   * Tab completes the word at the caret, Shift+Tab backwards, and while the list is shown,
   * Down and Up move through it as they do. Escape gives back what was typed while
   * completion owns the keys. With no word there, and nothing being completed, Tab moves
   * focus on, as it does anywhere.
   * @param event - The key.
   * @returns Whether completion took it.
   */
  const completionKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { selectionEnd, selectionStart, value } = event.currentTarget;
    const bare = !event.altKey && !event.ctrlKey && !event.metaKey;
    const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";

    // An arrow with a modifier stays the keymap's.
    if (arrow && bare && !event.shiftKey && list !== undefined) {
      event.preventDefault();
      complete({
        backwards: event.key === "ArrowUp",
        caret: selectionStart,
        place: timeline,
        text: value,
      });

      return true;
    }

    if (
      event.key === "Tab" &&
      bare &&
      selectionStart === selectionEnd &&
      (owned || completes(value, selectionStart))
    ) {
      event.preventDefault();
      complete({ backwards: event.shiftKey, caret: selectionStart, place: timeline, text: value });

      return true;
    }

    if (event.key === "Escape" && owned) {
      event.preventDefault();
      restore(timeline);

      return true;
    }

    return false;
  };

  // Escape lets go of a notice or a confirmation first, then of what the draft answers. With
  // none, it closes what stands in front of the focused Pane's Timeline, the options, the
  // Uploads, the search, or a draft, and with nothing in front, puts its Lookup card away.
  const escaped = () => {
    if (notice !== undefined || confirming !== undefined) {
      dismissNow(timeline);

      return;
    }

    if (answering !== undefined) {
      dropNow(timeline);

      return;
    }

    switch (main._tag) {
      case "Options": {
        closeTheOptions();
        break;
      }

      case "Uploads": {
        closeTheUploads();
        break;
      }

      case "Search": {
        closeTheSearch();
        break;
      }

      case "DirectDraft": {
        closeTheDraft();
        break;
      }

      case "Timeline": {
        closeCard(pane);
        break;
      }

      default: {
        main satisfies never;
      }
    }
  };

  /**
   * Sends what the composer holds, or the lines waiting to be confirmed. A Credential's
   * value typed here is refused, and let go of at once, the textarea's own value and React
   * DOM's tracker of it included, before anything else reads it.
   * @param element - The textarea.
   */
  const sendFrom = (element: HTMLTextAreaElement | null) => {
    if (
      element !== null &&
      linesOf(element.value).some((line) => typesCredential(line, context.aliases))
    ) {
      element.value = "";
    }

    if (confirming === undefined) {
      sendNow(timeline);
    } else {
      confirmNow(timeline);
    }
  };

  /**
   * While the formatting list is open, the core reads each key: it chooses a format, moves
   * the highlight, or puts the list away, or else is the textarea's as anywhere.
   * @param event - The key.
   * @returns Whether the list took it.
   */
  const formatKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (choosing === undefined) {
      return false;
    }

    const read = keyInList(choosing.highlighted, keyOf(event.nativeEvent));

    switch (read._tag) {
      case "Passed": {
        return false;
      }

      case "Chosen": {
        chooseFormat(read.format);
        break;
      }

      case "Moved": {
        moveFormat(read.highlight);
        break;
      }

      case "Dismissed": {
        dismissFormats(undefined);
        break;
      }

      default: {
        read satisfies never;
      }
    }

    event.preventDefault();

    return true;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const element = event.currentTarget;
    const { selectionEnd, selectionStart, value } = element;
    const caret = selectionStart === selectionEnd;
    // An arrow with a modifier is the keymap's, such as Alt+ArrowUp to the previous Timeline.
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;

    // Composing text in an input method keeps its own keys.
    if (event.nativeEvent.isComposing) {
      return;
    }

    if (formatKey(event)) {
      return;
    }

    // A command started over a draft is put away in one press, its list with it, before
    // anything else Escape would do.
    if (event.key === "Escape" && draft.aside !== undefined) {
      event.preventDefault();
      restoreNow(timeline);

      return;
    }

    if (completionKey(event)) {
      return;
    }

    // Enter that begins a new line is the textarea's own, so only one that sends is taken.
    const entered = enterPressed(enter, keyOf(event.nativeEvent), platform);

    if (entered === "Send") {
      event.preventDefault();
      sendFrom(element);
    } else if (event.key === "Escape") {
      event.preventDefault();
      escaped();
    } else if (
      event.key === "ArrowUp" &&
      plain &&
      caret &&
      !value.slice(0, selectionStart).includes("\n")
    ) {
      event.preventDefault();
      recallOne({ direction: "Older", timeline });
    } else if (
      event.key === "ArrowDown" &&
      plain &&
      caret &&
      !value.slice(selectionEnd).includes("\n")
    ) {
      event.preventDefault();
      recallOne({ direction: "Newer", timeline });
    }
  };

  const describedBy = describedByOf([
    [pending.length > 0, pendingId],
    [answering !== undefined, answeringId],
    [notice !== undefined || confirming !== undefined, noticeId],
    [offline !== undefined, hintId],
  ]);

  return (
    <div
      className={dropping ? `${styles.composer} ${styles.dropping}` : styles.composer}
      data-dropping={dropping ? "" : undefined}
      onDragLeave={(event) => {
        // Moving between what the composer holds leaves one part of it, not the composer.
        const to = event.relatedTarget;

        if (!(to instanceof Node && event.currentTarget.contains(to))) {
          setDropping(false);
        }
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <PendingUploads place={timeline} />
      {confirming === undefined ? null : (
        <div className={styles.notice} id={noticeId} role="alert">
          <p>
            Send {confirming.lines} lines to <bdi>{name}</bdi>? {sendKeys} sends them, and Escape
            keeps them in the message input.
          </p>
          <Button
            onPress={() => {
              sendFrom(input.current);
            }}
            size="small"
            variant="primary"
          >
            send {confirming.lines} lines
          </Button>
        </div>
      )}
      {notice === undefined || confirming !== undefined ? null : (
        <div className={`${styles.notice} ${styles.failure}`} id={noticeId} role="alert">
          <p>{notice.message}</p>
          {notice._tag === "Offering" ? (
            <Button
              onPress={() => {
                again(timeline);
              }}
              size="small"
            >
              {offerLabel(notice.offer)}
            </Button>
          ) : null}
          <IconButton
            icon="close"
            keys="Esc"
            label="dismiss"
            onPress={() => {
              dismissNow(timeline);
            }}
            size="small"
          />
        </div>
      )}
      {offline === undefined ? null : (
        <p className={styles.hint} id={hintId}>
          {offline}
        </p>
      )}
      {list === undefined ? null : (
        <Completions
          id={listId}
          list={list}
          onPick={(index) => {
            pickNow({ index, place: timeline, text: shown });
          }}
        />
      )}
      <FormatList
        choosing={choosing}
        id={formatsId}
        onPick={(format) => {
          chooseFormat(format);
        }}
        text={draft.text}
        typing={draft.typing}
      />
      {answering === undefined ? null : (
        <AnsweringLine
          answering={answering}
          id={answeringId}
          onDrop={() => {
            dropNow(timeline);
            input.current?.focus();
          }}
        />
      )}
      {/* A status, polite, present while the composer is, so what the list holds is announced. */}
      <output aria-live="polite" className={styles.status}>
        {said}
      </output>
      <div className={styles.line}>
        {before}
        <label className={styles.prompt} htmlFor={id}>
          {number === undefined ? null : <span className={styles.pane}>{number}</span>}
          <bdi>{name}</bdi>
          <AwayMark network={network} />
          <span aria-hidden="true">&gt;</span>
        </label>
        <PendingMark id={pendingId} words={pending} />
        <div className={styles.field}>
          <Backdrop backdrop={backdrop} text={draft.text} />
          <textarea
            {...controlling(controlled(choosing, formatsId, list, listId))}
            // Among several Panes, the number shown is said with what it is.
            aria-label={number === undefined ? undefined : `pane ${number}: ${name}`}
            aria-describedby={describedBy}
            aria-invalid={notice === undefined ? undefined : true}
            autoComplete="off"
            className={inputClass(draft.text)}
            data-composer=""
            id={id}
            onChange={(event) => {
              const { selectionStart, value } = event.currentTarget;
              const from = selectedFrom.current;

              // A selection read for one edit says nothing of the next, and the formatting
              // list was opened for the text before it.
              selectedFrom.current = undefined;

              if (choosing !== undefined) {
                dismissFormats(undefined);
              }

              setText(
                from === undefined
                  ? { caret: selectionStart, text: value, timeline }
                  : {
                      caret: selectionStart,
                      text: value,
                      timeline,
                      typing: { caret: selectionStart, from },
                    }
              );
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onScroll={(event) => {
              if (backdrop.current !== null) {
                backdrop.current.scrollTop = event.currentTarget.scrollTop;
              }
            }}
            placeholder={placeholder}
            ref={input}
            rows={1}
            spellCheck={spellcheck}
            value={shown}
          />
        </div>
        {enter === "newline" ? (
          <IconButton
            icon="send"
            keys={sendKeys}
            label="send"
            onPress={() => {
              sendFrom(input.current);
              input.current?.focus();
            }}
            size="small"
          />
        ) : null}
        <FileButtons add={add} />
        <CommandButton />
      </div>
    </div>
  );
};

/**
 * The composer under the Panes: the focused Pane's open Timeline's, or, with none open, the
 * one where commands that need no Timeline, such as `/network add` and `/set`, are typed.
 * Among several Panes, its prompt says the focused Pane's number, as its header does.
 * @param props - What stands before its prompt, such as the button that shows the sidebar.
 * @returns The composer.
 */
export const MainComposer = ({ before }: { readonly before?: ReactNode }) => {
  const shown = useAtomValue(openTimeline);
  const main = useAtomValue(mainView);
  const number = useAtomValue(paneNumber(useAtomValue(focusedId)));

  // A Direct Message not yet begun has a composer of its own, which says plain text to its
  // nick.
  if (main._tag === "DirectDraft") {
    return (
      <Composer
        before={before}
        name={main.nick}
        number={number}
        timeline={placeOfDraft(main.network, main.nick)}
      />
    );
  }

  // Its prompt names what the Pane shows: the options or the search by name, in front of
  // the Timeline it writes to.
  const name = main._tag === "Timeline" ? undefined : main._tag.toLowerCase();

  if (shown._tag === "Shown") {
    return (
      <Composer
        before={before}
        name={name ?? shown.description?.name ?? "Conversation"}
        number={number}
        timeline={shown.timeline}
      />
    );
  }

  // One composer element under every Timeline, so focus stays in it as Timelines open.
  return <Composer before={before} name={name ?? "iirc"} number={number} timeline="Nowhere" />;
};
