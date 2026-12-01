/**
 * The files pending in a composer, above its line: each with a preview of its own bytes,
 * read in the page, for an image every browser draws, else an icon, its name and size, and
 * how much was sent, as a bar and a percentage, with a button that cancels it, or, once it
 * failed, why, with one that sends it again where that could help and one that dismisses
 * it. Once kept, until the draft is sent, its link, with a button that renames it in place
 * and one that removes it from the Message, taking its link out of the draft. And the note
 * while Uploads are off, with a way to the options that turn them on, and why a send was
 * held back while any file waits.
 *
 * @packageDocumentation
 */
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { Place } from "@iirc/frontend/composer";
import { editFailureText, sizeText } from "@iirc/frontend/uploads";
import { useRef, useState } from "react";

import { composerState } from "../composer/composer-state.ts";
import { openOptions } from "../options/atoms.ts";
import { RenameField } from "../options/rename-field.tsx";
import { aliasesShown } from "../options/ui.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { Icon } from "../ui/icon.tsx";
import {
  failureOf,
  failureText,
  heldNoteIn,
  noteIn,
  offNote,
  pendingIn,
  percentOf,
  retryable,
} from "./model.ts";
import type { Pending, Stage } from "./model.ts";
import { uploadingState } from "./state.ts";
import {
  dismissUploadNote,
  dropUpload,
  previews,
  removeKept,
  renameKept,
  retry,
} from "./uploading.ts";

import styles from "./pending-uploads.module.css";

/**
 * A file's preview, or an icon.
 * @param props - The file's key.
 * @returns The thumbnail.
 */
const Thumbnail = ({ fileKey }: { readonly fileKey: string }) => {
  const preview = useAtomValue(previews).get(fileKey);

  return (
    <span className={styles.thumbnail}>
      {preview === undefined ? (
        <Icon className={styles.fileIcon} name="file" />
      ) : (
        // The name beside it says what it is.
        <img alt="" className={styles.image} src={preview} />
      )}
    </span>
  );
};

/**
 * One file kept, until its draft is sent: its name and size, and its link, or why a rename
 * failed, with a button that renames it in place, and one that removes it from the Message.
 * @param props - The file, and its stage.
 * @returns Its row.
 */
const KeptRow = ({
  file,
  stage,
}: {
  readonly file: Pending;
  readonly stage: Extract<Stage, { readonly _tag: "Kept" }>;
}) => {
  const remove = useAtomSet(removeKept);
  const rename = useAtomSet(renameKept);
  const [renaming, setRenaming] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const { name } = stage.upload;

  return (
    <li className={styles.upload} ref={row}>
      <Thumbnail fileKey={file.key} />
      <span className={styles.about}>
        {renaming ? (
          <RenameField
            label={`new name for ${name}`}
            name={name}
            onClose={() => {
              setRenaming(false);
              // Focus goes back to the button that opened the field.
              requestAnimationFrame(() => {
                row.current?.querySelector<HTMLElement>("[data-rename]")?.focus();
              });
            }}
            onRename={(to) => {
              rename({ key: file.key, name: to });
            }}
          />
        ) : (
          <span className={styles.name}>
            <bdi>{name}</bdi> · {sizeText(stage.upload.size)}
          </span>
        )}
        {stage.failure === undefined ? (
          <span className={styles.link}>{stage.upload.link}</span>
        ) : (
          <span className={styles.failure} role="alert">
            {editFailureText(stage.failure, name, "Rename")}
          </span>
        )}
      </span>
      <span className={styles.actions}>
        <Button
          aria-label={`rename ${name}`}
          data-rename
          isDisabled={renaming}
          isPending={stage.renaming}
          onPress={() => {
            setRenaming(true);
          }}
          size="small"
          variant="quiet"
        >
          rename
        </Button>
        {/* Worded in full, so it is not mistaken for deleting the Upload. */}
        <Button
          aria-label={`remove ${name} from this message`}
          onPress={() => {
            remove(file.key);
          }}
          size="small"
          variant="quiet"
        >
          remove from this message
        </Button>
      </span>
    </li>
  );
};

/**
 * How much of a file was sent: a bar, and the whole percentage once the browser said.
 * @param props - The file.
 * @returns The bar.
 */
const Sent = ({ file }: { readonly file: Pending }) => {
  // A file still checking whether Uploads are on shows as one sent nothing yet.
  const progress = file.stage._tag === "Sending" ? file.stage.progress : undefined;
  const percent = percentOf(progress);

  return (
    <span className={styles.sent}>
      <progress
        aria-label={`uploading ${file.name}`}
        className={styles.progress}
        max={progress?.total}
        value={progress?.loaded}
      />
      {percent === undefined ? null : <span className={styles.percent}>{percent}%</span>}
    </span>
  );
};

/**
 * One file pending.
 * @param props - The file.
 * @returns Its row.
 */
const Row = ({ file }: { readonly file: Pending }) => {
  const drop = useAtomSet(dropUpload);
  const again = useAtomSet(retry);
  const failure = failureOf(file);
  const said = failureText({ ...file, failure });

  if (file.stage._tag === "Kept") {
    return <KeptRow file={file} stage={file.stage} />;
  }

  return (
    <li className={styles.upload}>
      <Thumbnail fileKey={file.key} />
      <span className={styles.about}>
        <span className={styles.name}>
          <bdi>{file.name}</bdi> · {sizeText(file.size)}
        </span>
        {said === undefined ? (
          <Sent file={file} />
        ) : (
          <span className={styles.failure} role="alert">
            {said}
          </span>
        )}
      </span>
      <span className={styles.actions}>
        {failure !== undefined && retryable(failure) ? (
          <Button
            aria-label={`retry ${file.name}`}
            onPress={() => {
              again(file.key);
            }}
            size="small"
            variant="quiet"
          >
            retry
          </Button>
        ) : null}
        <IconButton
          icon="close"
          label={failure === undefined ? `cancel upload of ${file.name}` : `dismiss ${file.name}`}
          onPress={() => {
            drop(file.key);
          }}
          size="small"
        />
      </span>
    </li>
  );
};

/**
 * What a composer holds of uploading: its files pending, and the note while Uploads are off.
 * @param props - The composer's place.
 * @returns Them, or nothing.
 */
export const PendingUploads = ({ place }: { readonly place: Place }) => {
  const state = useAtomValue(uploadingState);
  const options = useAtomSet(openOptions);
  const dismissNote = useAtomSet(dismissUploadNote);
  const composers = useAtomValue(composerState);
  const aliases = useAtomValue(aliasesShown);
  const files = pendingIn(state, place);
  const missing = noteIn(state, place);
  // Derived as it is drawn from the files still pending, so it names only those, and goes
  // with the last of them, whichever way it went.
  const held = heldNoteIn(state, composers, place, aliases);

  return (
    <>
      {held === undefined ? null : (
        <div className={`${styles.notice} ${styles.failure}`} role="alert">
          <p className={styles.note}>{held}</p>
          <IconButton
            icon="close"
            label="dismiss note"
            onPress={() => {
              dismissNote(place);
            }}
            size="small"
          />
        </div>
      )}
      {missing === undefined ? null : (
        <div className={styles.notice}>
          <output className={styles.note}>{offNote(missing)}</output>
          <Button
            onPress={() => {
              options("");
            }}
            size="small"
          >
            open settings
          </Button>
          <IconButton
            icon="close"
            label="dismiss note"
            onPress={() => {
              dismissNote(place);
            }}
            size="small"
          />
        </div>
      )}
      {files.length === 0 ? null : (
        <ul aria-label="uploads" className={styles.uploads}>
          {files.map((file) => (
            <Row file={file} key={file.key} />
          ))}
        </ul>
      )}
    </>
  );
};
