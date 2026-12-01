/**
 * The development page of the Composer's uploads: every state in the fixture list, drawn by
 * the view as a composer draws it, each from a registry of its own, at `/uploads.html`
 * under `bun run dev`. The build leaves it out.
 *
 * @packageDocumentation
 */
import "../ui/theme.css";
import "../theme/fonts.css";
import { RegistryContext, scheduleTask } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { composerState } from "../composer/composer-state.ts";
import { watchTheme } from "../theme/atoms.ts";
import { fixtures, place } from "./fixtures.ts";
import { PendingUploads } from "./pending-uploads.tsx";
import { uploadingState } from "./state.ts";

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
      </main>
    </StrictMode>
  );
}
