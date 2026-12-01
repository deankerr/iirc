/**
 * The development page of uploads, at `/uploads.html` under `bun run dev`: every state of
 * the Composer's uploads, drawn as a composer draws it, then every state of the Uploads view,
 * drawn in a box a Pane's size over a stand-in Daemon, each from a registry of its own. The
 * build leaves it out. A thumbnail or an image opened asks the dev server's Daemon, so with
 * none running it shows its icon instead.
 *
 * @packageDocumentation
 */
import "../ui/theme.css";
import "../theme/fonts.css";
import { RegistryContext, scheduleTask } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { runtime } from "../app/runtime.ts";
import { composerState } from "../composer/composer-state.ts";
import { watchTheme } from "../theme/atoms.ts";
import { fixtures, place } from "./fixtures.ts";
import { listFixtures } from "./list-fixtures.ts";
import { galleryShown } from "./list.ts";
import { PendingUploads } from "./pending-uploads.tsx";
import { standIn } from "./stand-in.ts";
import { uploadingState } from "./state.ts";
import { UploadsView } from "./uploads-view.tsx";

import styles from "./development.module.css";

watchTheme(AtomRegistry.make({ scheduleTask }));

// Each state in a registry of its own, so pressing a button in one changes no other.
const drawn = fixtures.map((fixture) => ({
  ...fixture,
  registry: AtomRegistry.make({
    initialValues: [
      [uploadingState, fixture.state],
      [composerState, fixture.composers],
    ],
    scheduleTask,
  }),
}));

const views = listFixtures.map((fixture) => ({
  ...fixture,
  registry: AtomRegistry.make({
    initialValues: [
      [runtime.layer, standIn(fixture.scene).layer],
      [galleryShown, fixture.gallery],
    ],
    scheduleTask,
  }),
}));

const root = document.querySelector("#root");

if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <main className={styles.page}>
        {drawn.map(({ name, registry }) => (
          <section className={styles.fixture} key={name}>
            <h2 className={styles.heading}>{name}</h2>
            <RegistryContext.Provider value={registry}>
              <div className={styles.composer}>
                <PendingUploads place={place} />
              </div>
            </RegistryContext.Provider>
          </section>
        ))}
        {views.map(({ name, registry }) => (
          <section className={styles.fixture} key={`view ${name}`}>
            <h2 className={styles.heading}>uploads view: {name}</h2>
            <RegistryContext.Provider value={registry}>
              <div className={styles.pane}>
                <UploadsView pane={`pane-${name}`} />
              </div>
            </RegistryContext.Provider>
          </section>
        ))}
      </main>
    </StrictMode>
  );
}
