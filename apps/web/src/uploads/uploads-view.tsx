/**
 * The Uploads view, in a Pane of its own: a search by name, a kind, an order, and a switch
 * to a gallery, over the Uploads as a table of fixed columns (thumbnail, name, type, size,
 * uploaded, expires) or a grid of thumbnails, with one menu each to open, copy the link,
 * rename, find in conversations, or delete. Above them, where the Uploads are kept and how
 * much they take, or, while Uploads are off, the options to set, each opening the options
 * filtered to it. Every box has a fixed size, so nothing in a row moves as it is drawn
 * again: a copied link is noted outside the rows, and so is a rename or a delete that
 * failed. Escape shows what the Pane showed before, unless something in the view took it.
 *
 * @packageDocumentation
 */
import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react";
import type { Upload, UploadKind, UploadSort } from "@iirc/api";
import { sizeText, thumbnailed } from "@iirc/frontend/uploads";
import { AsyncResult } from "effect/reactivity";
import type { KeyboardEvent } from "react";
import { useContext, useEffect, useState } from "react";
import {
  Button as AriaButton,
  Input,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem,
  MenuTrigger,
  SearchField,
  Select,
  SelectValue,
  UNSTABLE_Toast as Toast,
  UNSTABLE_ToastContent as ToastContent,
  UNSTABLE_ToastRegion as ToastRegion,
} from "react-aria-components";

import { composerFocus } from "../composer/atoms.ts";
import { closeUploads, openOptions } from "../options/atoms.ts";
import { timeShown } from "../options/ui.ts";
import { PaneBar } from "../panes/pane-bar.tsx";
import { LightboxOverlay } from "../previews/lightbox.tsx";
import { showSearch } from "../search/atoms.ts";
import { Button, IconButton, ToggleButton } from "../ui/button.tsx";
import { datedClockFor } from "../ui/clock.ts";
import { formattedAt } from "../ui/dates.ts";
import { Icon } from "../ui/icon.tsx";
import type { IconName } from "../ui/icon.tsx";
import { Popover } from "../ui/overlays.tsx";
import {
  chooseKind,
  chooseSort,
  copyLink,
  deleteAsked,
  galleryShown,
  listing,
  listQuery,
  notes,
  readAgain,
  renameAsked,
  retryList,
  searchTyped,
  showMore,
  storageRead,
  submitSearch,
  typeSearch,
  writing,
} from "./list.ts";
import type { Note, Storage } from "./list.ts";
import { DeleteDialog, RenameDialog } from "./upload-dialogs.tsx";

import styles from "./uploads-view.module.css";

/** Each kind the list can be narrowed to, and every kind, as the menu names them. */
const kinds: readonly { readonly id: UploadKind | "all"; readonly text: string }[] = [
  { id: "all", text: "all kinds" },
  { id: "image", text: "images" },
  { id: "video", text: "videos" },
  { id: "audio", text: "audio" },
  { id: "text", text: "text" },
  { id: "file", text: "other files" },
];

/** Each order the list can be in. */
const sorts: readonly { readonly id: UploadSort; readonly text: string }[] = [
  { id: "newest", text: "newest" },
  { id: "oldest", text: "oldest" },
  { id: "largest", text: "largest" },
  { id: "name", text: "name" },
];

/**
 * An Upload's media type without its parameters, such as `text/plain` for
 * `text/plain; charset=utf-8`.
 * @param type - The type.
 * @returns Its essence.
 */
const essenceOf = (type: string): string => type.split(";")[0]?.trim() ?? type;

/**
 * The icon an Upload with no thumbnail shows, by what its type broadly is.
 * @param type - Its type.
 * @returns The icon's name.
 */
const iconOf = (type: string): IconName => {
  const [top] = essenceOf(type).split("/");

  if (top === "image") {
    return "camera";
  }

  return top === "video" || top === "audio" ? "play" : "file";
};

/**
 * An Upload's thumbnail, read under the page's sign-in, or an icon for one with none or one
 * that could not be read, in the same box either way.
 * @param props - The Upload.
 * @returns The thumbnail.
 */
const Thumbnail = ({ upload }: { readonly upload: Upload }) => {
  const [unread, setUnread] = useState(false);

  return (
    <span className={styles.thumbnail}>
      {upload.hasThumbnail && !unread ? (
        // The name beside it says what it is.
        <img
          alt=""
          className={styles.image}
          decoding="async"
          loading="lazy"
          onError={() => {
            setUnread(true);
          }}
          src={`/api/uploads/${upload.id}/thumbnail`}
        />
      ) : (
        <Icon className={styles.icon} name={iconOf(upload.type)} />
      )}
    </span>
  );
};

/**
 * When an Upload was uploaded, or when it expires, as the Owner's clock draws a date.
 * @param props - The instant, or none for an Upload that never expires.
 * @returns The text.
 */
const When = ({ at }: { readonly at: number | undefined }) => {
  const shown = useAtomValue(timeShown);

  return at === undefined ? "never" : (formattedAt(datedClockFor(shown), at) ?? "unknown");
};

/**
 * What can be done to an Upload, as one menu: open it, an image in the lightbox and any
 * other in a new tab, copy its link, rename it, find where it was shared, or delete it.
 * @param props - The Upload.
 * @returns The menu's button, its menu, and the lightbox while it is open.
 */
const Actions = ({ upload }: { readonly upload: Upload }) => {
  const registry = useContext(RegistryContext);
  const copy = useAtomSet(copyLink);
  const search = useAtomSet(showSearch);
  const [shown, setShown] = useState(false);
  const inPlace = thumbnailed(upload.type);
  // Another write for an Upload waits until the Daemon answers the one sent.
  const busy = useAtomValue(writing).includes(upload.id);

  const actions = new Map<string, () => void>([
    [
      "open",
      () => {
        setShown(true);
      },
    ],
    [
      "copy",
      () => {
        copy(upload);
      },
    ],
    [
      "rename",
      () => {
        registry.set(renameAsked, upload);
      },
    ],
    [
      "find",
      () => {
        // The id is in every link to it, so a search for it finds each Message that shared it.
        search(upload.id);
      },
    ],
    [
      "delete",
      () => {
        registry.set(deleteAsked, upload);
      },
    ],
  ]);

  return (
    <>
      <MenuTrigger>
        <IconButton icon="more" label={`actions for ${upload.name}`} size="small" />
        <Popover className={styles.popover} placement="bottom end">
          <Menu
            aria-label={`actions for ${upload.name}`}
            className={styles.menu}
            disabledKeys={busy ? ["rename", "delete"] : []}
            onAction={(key) => {
              actions.get(String(key))?.();
            }}
          >
            {inPlace ? (
              <MenuItem className={styles.entry} id="open">
                open
              </MenuItem>
            ) : (
              <MenuItem
                className={styles.entry}
                href={upload.link}
                id="open"
                rel="noopener noreferrer"
                target="_blank"
              >
                open
              </MenuItem>
            )}
            <MenuItem className={styles.entry} id="copy">
              copy link
            </MenuItem>
            <MenuItem className={styles.entry} id="rename">
              rename
            </MenuItem>
            <MenuItem className={styles.entry} id="find">
              find in conversations
            </MenuItem>
            <MenuItem className={`${styles.entry} ${styles.dangerous}`} id="delete">
              delete
            </MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
      {inPlace ? (
        <LightboxOverlay
          alt={upload.name}
          isOpen={shown}
          link={upload.link}
          onOpenChange={setShown}
          src={`/api/uploads/${upload.id}/file`}
        />
      ) : null}
    </>
  );
};

/**
 * The Uploads as a table, one row each, in columns of fixed widths.
 * @param props - The Uploads.
 * @returns The table.
 */
const Table = ({ uploads }: { readonly uploads: readonly Upload[] }) => (
  <table aria-label="uploads" className={styles.table}>
    <colgroup>
      <col className={styles.thumbnailColumn} />
      <col />
      <col className={styles.typeColumn} />
      <col className={styles.sizeColumn} />
      <col className={`${styles.whenColumn} ${styles.uploadedColumn}`} />
      <col className={`${styles.whenColumn} ${styles.expiresColumn}`} />
      <col className={styles.actionsColumn} />
    </colgroup>
    <thead>
      <tr>
        <th>
          <span className={styles.hidden}>thumbnail</span>
        </th>
        <th>name</th>
        <th className={styles.type}>type</th>
        <th className={styles.size}>size</th>
        <th className={styles.when}>uploaded</th>
        <th className={styles.when}>expires</th>
        <th>
          <span className={styles.hidden}>actions</span>
        </th>
      </tr>
    </thead>
    <tbody>
      {uploads.map((upload) => (
        <tr className={styles.row} data-upload={upload.id} key={upload.id}>
          <td>
            <Thumbnail upload={upload} />
          </td>
          <td className={styles.name}>
            <bdi>{upload.name}</bdi>
          </td>
          <td className={styles.type}>{essenceOf(upload.type)}</td>
          <td className={styles.size}>{sizeText(upload.size)}</td>
          <td className={styles.when}>
            <When at={upload.uploadedAt} />
          </td>
          <td className={styles.when}>
            <When at={upload.expiresAt} />
          </td>
          <td>
            <Actions upload={upload} />
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);

/**
 * The Uploads as a grid of thumbnails, each with its name, its size, and its menu.
 * @param props - The Uploads.
 * @returns The grid.
 */
const Gallery = ({ uploads }: { readonly uploads: readonly Upload[] }) => (
  <ul aria-label="uploads" className={styles.gallery}>
    {uploads.map((upload) => (
      <li className={styles.card} data-upload={upload.id} key={upload.id}>
        <Thumbnail upload={upload} />
        <span className={styles.caption}>
          <span className={styles.name}>
            <bdi>{upload.name}</bdi>
          </span>
          <Actions upload={upload} />
        </span>
        <span className={styles.details}>
          {sizeText(upload.size)} · {essenceOf(upload.type)}
        </span>
      </li>
    ))}
  </ul>
);

/**
 * The Uploads as they are read: being read, failed with a way to read them again, none, or
 * each page read so far, with a way to read the next.
 * @returns The list.
 */
const Listed = () => {
  const shown = useAtomValue(listing);
  const gallery = useAtomValue(galleryShown);
  const query = useAtomValue(listQuery);
  const retry = useAtomSet(retryList);
  const more = useAtomSet(showMore);

  const tryAgain = (
    <Button
      onPress={() => {
        retry(undefined);
      }}
      size="small"
    >
      try again
    </Button>
  );

  switch (shown._tag) {
    case "Loading": {
      return <p className={styles.muted}>loading…</p>;
    }

    case "Failed": {
      return (
        <div className={styles.failure} role="alert">
          <p>The daemon didn&apos;t list your uploads.</p>
          {tryAgain}
        </div>
      );
    }

    case "Listed": {
      if (shown.uploads.length === 0) {
        const narrowed = query.search.trim() !== "" || query.kind !== undefined;

        return (
          <p className={styles.muted}>
            {narrowed ? "No uploads match." : "No uploads yet. Files you upload show here."}
          </p>
        );
      }

      return (
        <>
          {gallery ? <Gallery uploads={shown.uploads} /> : <Table uploads={shown.uploads} />}
          {shown.more === "More" ? (
            <Button
              className={styles.more}
              onPress={() => {
                more(undefined);
              }}
              size="small"
            >
              load more
            </Button>
          ) : null}
          {shown.more === "Loading" ? <p className={styles.muted}>loading…</p> : null}
          {shown.more === "Failed" ? (
            <div className={styles.failure} role="alert">
              <p>The daemon didn&apos;t list more uploads.</p>
              {tryAgain}
            </div>
          ) : null}
        </>
      );
    }

    default: {
      return shown satisfies never;
    }
  }
};

/**
 * What goes before a name in a list of them: nothing before the first, `and` before the
 * last, and a comma before any other.
 * @param index - Where the name is.
 * @param count - How many names.
 * @returns What goes before it.
 */
const separatorAt = (index: number, count: number): string => {
  if (index === 0) {
    return "";
  }

  return index === count - 1 ? " and " : ", ";
};

/**
 * The options that must be set before Uploads are on, each opening the options filtered
 * to it.
 * @param props - Their names.
 * @returns The note.
 */
const Off = ({ unset }: { readonly unset: readonly string[] }) => {
  const options = useAtomSet(openOptions);

  return (
    <p className={styles.storage}>
      {unset.length === 0 ? "Uploads are off." : "Uploads are off until you set "}
      {unset.map((name, index) => (
        <span key={name}>
          {separatorAt(index, unset.length)}
          <Button
            aria-label={`show ${name} in settings`}
            className={styles.option}
            onPress={() => {
              options(name);
            }}
            variant="text"
          >
            {name}
          </Button>
        </span>
      ))}
      {unset.length === 0 ? null : "."}
    </p>
  );
};

/**
 * Where the Uploads are kept, whether it works, and how much they take, or the options to
 * set while Uploads are off. Nothing shows until it is read, and a read that failed says so.
 * @returns The line.
 */
const StorageLine = () => {
  const read = useAtomValue(storageRead);

  if (AsyncResult.isFailure(read)) {
    return <p className={`${styles.storage} ${styles.muted}`}>storage: unknown</p>;
  }

  if (!AsyncResult.isSuccess(read)) {
    return <p className={`${styles.storage} ${styles.muted}`}>storage: loading…</p>;
  }

  const storage: Storage = read.value;

  if (storage._tag === "Off") {
    return <Off unset={storage.unsetOptions} />;
  }

  const { probe, store, totalBytes, uploadCount } = storage.health;

  return (
    <p className={styles.storage}>
      storage: {store === "s3" ? "bucket" : "disk"} ·{" "}
      {probe._tag === "Reachable" ? (
        <span className={styles.ok}>working</span>
      ) : (
        <span className={styles.danger}>
          not working: <bdi>{probe.reason}</bdi>
        </span>
      )}{" "}
      · {uploadCount === 1 ? "1 upload" : `${uploadCount} uploads`} · {sizeText(totalBytes)}
    </p>
  );
};

/**
 * One of a few choices, as a select.
 * @param props - What it chooses, its choices, the one chosen, and what choosing does.
 * @returns The select.
 */
const Choice = <K extends string>({
  choices,
  label,
  onChoose,
  value,
}: {
  readonly label: string;
  readonly choices: readonly { readonly id: K; readonly text: string }[];
  readonly value: K;
  readonly onChoose: (choice: K) => void;
}) => (
  <Select
    aria-label={label}
    className={styles.select}
    data-choice={label}
    onChange={(key) => {
      const chosen = choices.find((choice) => choice.id === key);

      if (chosen !== undefined) {
        onChoose(chosen.id);
      }
    }}
    value={value}
  >
    <AriaButton className={styles.selectButton}>
      <SelectValue />
      <Icon name="expanded" />
    </AriaButton>
    <Popover className={styles.popover} placement="bottom start">
      <ListBox className={styles.menu} items={choices}>
        {(choice) => (
          <ListBoxItem className={styles.entry} id={choice.id}>
            {choice.text}
          </ListBoxItem>
        )}
      </ListBox>
    </Popover>
  </Select>
);

/**
 * The search, the kind, the order, and the gallery switch.
 * @returns The controls.
 */
const Controls = () => {
  const typed = useAtomValue(searchTyped);
  const query = useAtomValue(listQuery);
  const gallery = useAtomValue(galleryShown);
  const type = useAtomSet(typeSearch);
  const submit = useAtomSet(submitSearch);
  const kind = useAtomSet(chooseKind);
  const sort = useAtomSet(chooseSort);
  const registry = useContext(RegistryContext);

  return (
    <div className={styles.head}>
      <SearchField
        aria-label="search uploads by name"
        // The Owner opened the view to find an Upload, so the search takes the focus.
        // oxlint-disable-next-line jsx-a11y/no-autofocus
        autoFocus
        className={styles.search}
        onChange={type}
        onSubmit={() => {
          submit(undefined);
        }}
        value={typed}
      >
        <Input className={styles.searchInput} placeholder="search by name" />
      </SearchField>
      <Choice
        choices={kinds}
        label="kind"
        onChoose={(chosen) => {
          kind(chosen === "all" ? undefined : chosen);
        }}
        value={query.kind ?? "all"}
      />
      <Choice choices={sorts} label="sort" onChoose={sort} value={query.sort} />
      <ToggleButton
        isSelected={gallery}
        onChange={(on) => {
          registry.set(galleryShown, on);
        }}
        size="small"
        variant="quiet"
      >
        gallery
      </ToggleButton>
    </div>
  );
};

/**
 * The notes of what was done, or could not be, outside the rows, so none of them moves.
 * @returns The notes, while any shows.
 */
const Notes = () => {
  const queue = useAtomValue(notes);

  return (
    <ToastRegion<Note> aria-label="notes" className={styles.notes} queue={queue}>
      {({ toast }) => (
        <Toast
          className={toast.content.failed ? `${styles.note} ${styles.danger}` : styles.note}
          toast={toast}
        >
          <ToastContent className={styles.noteText}>{toast.content.text}</ToastContent>
          <IconButton icon="close" label="dismiss" size="small" slot="close" />
        </Toast>
      )}
    </ToastRegion>
  );
};

/**
 * The Uploads view, in a Pane.
 * @param props - The Pane.
 * @returns The view.
 */
export const UploadsView = ({ pane }: { readonly pane: string }) => {
  const close = useAtomSet(closeUploads);
  const registry = useContext(RegistryContext);
  const storage = useAtomValue(storageRead);
  // The daemon lists nothing while Uploads are off, so the view says nothing of a list.
  const off = AsyncResult.isSuccess(storage) && storage.value._tag === "Off";

  // What was read is kept while the view is closed, and read again when it next opens.
  // A question open as it closed is let go, so opening it again, perhaps signed in anew,
  // asks nothing.
  useEffect(
    () => () => {
      readAgain(registry);
      registry.set(deleteAsked, undefined);
      registry.set(renameAsked, undefined);
    },
    [registry]
  );

  // Escape closes the view, and gives the composer the focus, as closing the options does,
  // unless something in it took it first: the search while it holds text, a menu, or a
  // question.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      close();
      registry.set(composerFocus, registry.get(composerFocus) + 1);
    }
  };

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- it only hears Escape from what is inside it, each of which takes its own keys.
    <section aria-label="uploads" className={styles.view} onKeyDown={onKeyDown}>
      <PaneBar name="uploads" pane={pane} />
      <Controls />
      <StorageLine />
      <div className={styles.body}>{off ? null : <Listed />}</div>
      <DeleteDialog />
      <RenameDialog />
      <Notes />
    </section>
  );
};
