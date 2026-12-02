/**
 * The questions the Uploads view asks of one Upload: whether to delete it, which nothing
 * sends until the Owner confirms, and what to rename it to. Cancel, Escape, or a press
 * outside either sends nothing.
 *
 * @packageDocumentation
 */
import { useAtom, useAtomSet } from "@effect/atom-react";
import { Dialog, Heading, Modal } from "react-aria-components";

import { Button } from "../ui/button.tsx";
import { ModalOverlay } from "../ui/overlays.tsx";
import { confirmDelete, deleteAsked, renameAsked, renameListed } from "./list.ts";
import { RenameField } from "./rename-field.tsx";

import styles from "./uploads-view.module.css";

/**
 * The question before an Upload is deleted. It says what deleting promises: the link stops
 * working at once, everywhere it was shared, and a copy already opened or saved cannot be
 * called back.
 * @returns The dialog, while a delete is asked.
 */
export const DeleteDialog = () => {
  const [upload, ask] = useAtom(deleteAsked);
  const confirm = useAtomSet(confirmDelete);

  return (
    <ModalOverlay
      className={styles.overlay}
      isDismissable
      isOpen={upload !== undefined}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          ask(undefined);
        }
      }}
    >
      <Modal className={styles.modal}>
        <Dialog className={`${styles.dialog} ${styles.danger}`} role="alertdialog">
          {upload === undefined ? null : (
            <div className={styles.content}>
              <Heading className={styles.heading} slot="title">
                Delete <bdi>{upload.name}</bdi>?
              </Heading>
              <p className={styles.prose}>
                Its link stops working right away, wherever you shared it. A copy someone already
                opened or saved stays with them.
              </p>
              <div className={styles.actions}>
                <Button
                  // The Owner asked, so the answer that does what they asked takes focus.
                  // oxlint-disable-next-line jsx-a11y/no-autofocus
                  autoFocus
                  onPress={() => {
                    confirm(undefined);
                  }}
                  variant="primary"
                >
                  delete
                </Button>
                <Button
                  onPress={() => {
                    ask(undefined);
                  }}
                >
                  cancel
                </Button>
              </div>
            </div>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
};

/**
 * The field that renames an Upload, over the view, so no row moves for it.
 * @returns The dialog, while a rename is asked.
 */
export const RenameDialog = () => {
  const [upload, ask] = useAtom(renameAsked);
  const rename = useAtomSet(renameListed);

  const close = () => {
    ask(undefined);
  };

  return (
    <ModalOverlay
      className={styles.overlay}
      isDismissable
      isOpen={upload !== undefined}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          close();
        }
      }}
    >
      <Modal className={styles.modal}>
        <Dialog aria-label="rename" className={styles.dialog}>
          {upload === undefined ? null : (
            <div className={styles.content}>
              <Heading className={styles.heading} slot="title">
                rename <bdi>{upload.name}</bdi>
              </Heading>
              <RenameField
                label={`new name for ${upload.name}`}
                name={upload.name}
                onClose={close}
                onRename={(name) => {
                  rename({ name, upload });
                }}
              />
            </div>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
};
