/**
 * The lightbox, which shows an image over the whole screen, as large as fits and no larger
 * than it, with the link it is a Preview of under it. A press anywhere on it closes it,
 * except on the link, as does a press on the dimmed screen around it or Escape, and focus
 * returns to the control that opened it.
 *
 * @packageDocumentation
 */
import type { ReactElement } from "react";
import { Button, Dialog, DialogTrigger, Modal } from "react-aria-components";

import { ModalOverlay } from "../ui/overlays.tsx";

import styles from "./lightbox.module.css";

/**
 * A control, which opens the lightbox of an image when pressed.
 * @param props - The control, which must be a React Aria button; what the image is called;
 *   where it is drawn from; and the link it is a Preview of.
 * @returns The control, and its lightbox while it is open.
 */
export const Lightbox = ({
  alt,
  children,
  link,
  src,
}: {
  readonly alt: string;
  readonly children: ReactElement;
  readonly link: string;
  readonly src: string;
}) => (
  <DialogTrigger>
    {children}
    <ModalOverlay className={styles.overlay} isDismissable>
      <Modal className={styles.modal}>
        <Dialog aria-label={alt} className={styles.dialog}>
          {/* The image is the lightbox's close control: a press on it closes, as its slot asks. */}
          <Button aria-label="close" className={styles.closes} slot="close">
            <img alt={alt} className={styles.large} referrerPolicy="no-referrer" src={src} />
          </Button>
          <a className={styles.page} href={link} rel="noopener noreferrer" target="_blank">
            <bdi>{link}</bdi>
          </a>
        </Dialog>
      </Modal>
    </ModalOverlay>
  </DialogTrigger>
);
