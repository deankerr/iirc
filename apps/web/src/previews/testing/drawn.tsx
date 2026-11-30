/**
 * What a Preview's test stands in for the browser: a place on the page to draw in, under a
 * registry of its own, the device's setting to reduce motion, a frame that loads nothing,
 * and a press as a person makes one.
 *
 * @packageDocumentation
 */
import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import type { Atom } from "effect/reactivity";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";

/** What each test set up, to put back after it. */
const restores: (() => void)[] = [];

/**
 * Draws an element in a new registry, as a page newly loaded does.
 * @param element - What to draw.
 * @param initial - What atoms hold as it starts, such as the options read.
 * @returns Where it is drawn.
 */
export const drawn = async (
  element: ReactElement,
  initial: Iterable<readonly [Atom.Atom<unknown>, unknown]> = []
): Promise<HTMLElement> => {
  const registry = AtomRegistry.make({ initialValues: initial });
  const container = document.createElement("div");

  document.body.append(container);

  const root = createRoot(container);

  await act(async () => {
    root.render(<RegistryContext.Provider value={registry}>{element}</RegistryContext.Provider>);
    await Promise.resolve();
  });

  restores.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  return container;
};

/**
 * Sets whether the device reduces motion.
 * @param reduce - Whether it does.
 */
export const reducingMotion = (reduce: boolean) => {
  const original = window.matchMedia.bind(window);

  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = original(query);

    if (query.includes("prefers-reduced-motion")) {
      Object.defineProperty(list, "matches", { value: reduce });
    }

    return list;
  });

  restores.push(() => {
    vi.restoreAllMocks();
  });
};

/** What of happy-dom's settings a frame's loading reads. */
interface FrameSettings {
  enableIframePageLoading: boolean;
  navigation: { disableChildFrameNavigation: boolean };
}

/**
 * Whether happy-dom's own part of its window holds the settings a frame's loading reads.
 * @param happy - It.
 * @returns Whether it does.
 */
const holdsSettings = (happy: unknown): happy is { readonly settings: FrameSettings } =>
  typeof happy === "object" && happy !== null && "settings" in happy;

/**
 * Lets a frame load as a browser's does, for what mounts after, while it navigates nowhere,
 * so nothing is fetched from its host. Otherwise happy-dom refuses it, and prints so.
 */
export const framesGoNowhere = () => {
  if (!("happyDOM" in window && holdsSettings(window.happyDOM))) {
    throw new Error("a frame's loading is set only in happy-dom");
  }

  const { settings } = window.happyDOM;
  const { enableIframePageLoading } = settings;
  const { disableChildFrameNavigation } = settings.navigation;

  settings.enableIframePageLoading = true;
  settings.navigation.disableChildFrameNavigation = true;
  restores.push(() => {
    settings.enableIframePageLoading = enableIframePageLoading;
    settings.navigation.disableChildFrameNavigation = disableChildFrameNavigation;
  });
};

/**
 * Presses an element, as a pointer does.
 * @param element - The element.
 */
export const pressed = async (element: Element | null | undefined) => {
  await act(async () => {
    if (element instanceof HTMLElement) {
      element.focus();
      element.click();
    }

    await Promise.resolve();
  });
};

/**
 * Tells an element an event happened to it, as a browser does when media loads.
 * @param element - The element.
 * @param type - What happened, such as `load`.
 */
export const happened = async (element: Element | null | undefined, type: string) => {
  await act(async () => {
    element?.dispatchEvent(new Event(type));
    await Promise.resolve();
  });
};

/** Puts back everything a test set up, the last first. */
export const restored = () => {
  for (const restore of restores.splice(0).toReversed()) {
    restore();
  }
};
