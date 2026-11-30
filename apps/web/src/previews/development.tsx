/**
 * The development page of Previews: every shape in the fixture list, drawn by the view as a
 * Timeline draws it, at `/previews.html` under `bun run dev`. The build leaves it out.
 *
 * @packageDocumentation
 */
import "../ui/theme.css";
import "../theme/fonts.css";
import { RegistryContext, scheduleTask } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { watchTheme } from "../theme/atoms.ts";
import { fixtures } from "./fixtures.ts";
import { PreviewView } from "./preview-view.tsx";

import styles from "./development.module.css";

const registry = AtomRegistry.make({ scheduleTask });

watchTheme(registry);

const root = document.querySelector("#root");

if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <RegistryContext.Provider value={registry}>
        <main className={styles.page}>
          {fixtures.map(({ name, preview }) => (
            <section className={styles.fixture} key={name}>
              <h2 className={styles.heading}>{name}</h2>
              <div className={styles.row}>
                <PreviewView preview={preview} />
              </div>
            </section>
          ))}
        </main>
      </RegistryContext.Provider>
    </StrictMode>
  );
}
