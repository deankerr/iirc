import { Input, Instant } from "@iirc/client";
import { Journal, NetworkId } from "@iirc/runtime/journal";
import type { Change, JournalRecord } from "@iirc/runtime/journal";
import { makeMemoryJournal } from "@iirc/runtime/testing";
import { Deferred, Effect, Exit, Fiber, Layer, Logger, Stream } from "effect";
import type { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  UiChangedSince,
  UiConfiguration,
  foldChange,
  inForceOf,
  layerUiConfiguration,
  nothingHeld,
} from "./ui.ts";

// No logger, so what the code under test logs is not printed over the test run.
const quiet = Logger.layer([]);

const set = (option: string, value: Schema.Json) => ({ _tag: "UiSet", option, value }) as const;

const unset = (option: string) => ({ _tag: "UiUnset", option }) as const;

const fold = (changes: readonly Change[]) => {
  let held = nothingHeld;

  for (const [index, change] of changes.entries()) {
    held = foldChange(held, change, index + 1);
  }

  return inForceOf(held);
};

describe("folding the ui options", () => {
  it("takes the latest Change of each option, and an unset back to its default", () => {
    expect(
      fold([
        set("conversation.timeFormat", "HH:mm:ss"),
        set("theme", "dark"),
        set("conversation.timeFormat", "none"),
        set("conversation.activity", "quiet"),
        unset("theme"),
      ])
    ).toStrictEqual({
      options: {
        aliases: [],
        "conversation.activity": "quiet",
        "conversation.colors": "theme",
        "conversation.dateFormat": "full",
        "conversation.layout": "columns",
        "conversation.maxWidth": "none",
        "conversation.nickBrackets": true,
        "conversation.nickPrefix": true,
        "conversation.nickWidth": 16,
        "conversation.spacing": 0.3,
        "conversation.timeFormat": "none",
        font: "system",
        "font.lineHeight": 1.45,
        "font.size": 14,
        "input.enter": "send",
        "input.nickSuffix": ": ",
        "input.spellcheck": true,
        logs: "info",
        "members.width": 18,
        previews: "off",
        "previews.conversations": {},
        "sidebar.networks": [],
        "sidebar.order": [],
        "sidebar.pinned": [],
        theme: "system",
        "theme.dark": "dark",
        "theme.imported": [],
        "theme.light": "light",
        "unread.markRead": "latest",
        "unread.muted": [],
        "unread.quietBots": false,
      },
      sequence: 5,
    });
  });

  it("changes no option for a Change it cannot read, though its sequence is the last", () => {
    expect(
      fold([
        set("conversation.timeFormat", "HH:mm:ss"),
        set("conversation.timeFormat", "noon"),
        set("palette", "dusk"),
        unset("nope"),
      ])
    ).toStrictEqual({
      options: {
        aliases: [],
        "conversation.activity": "all",
        "conversation.colors": "theme",
        "conversation.dateFormat": "full",
        "conversation.layout": "columns",
        "conversation.maxWidth": "none",
        "conversation.nickBrackets": true,
        "conversation.nickPrefix": true,
        "conversation.nickWidth": 16,
        "conversation.spacing": 0.3,
        "conversation.timeFormat": "HH:mm:ss",
        font: "system",
        "font.lineHeight": 1.45,
        "font.size": 14,
        "input.enter": "send",
        "input.nickSuffix": ": ",
        "input.spellcheck": true,
        logs: "info",
        "members.width": 18,
        previews: "off",
        "previews.conversations": {},
        "sidebar.networks": [],
        "sidebar.order": [],
        "sidebar.pinned": [],
        theme: "system",
        "theme.dark": "dark",
        "theme.imported": [],
        "theme.light": "light",
        "unread.markRead": "latest",
        "unread.muted": [],
        "unread.quietBots": false,
      },
      sequence: 4,
    });
  });
});

describe("the ui options, kept", () => {
  it("folds them again from the Journal on a restart, past every Network's Entries", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const journal = yield* makeMemoryJournal;
        const layer = layerUiConfiguration.pipe(Layer.provide(Layer.succeed(Journal, journal)));

        const retry: JournalRecord = {
          _tag: "Input",
          input: Input.cases.Retry.make({ at: Instant.make(1) }),
          network: NetworkId.make("libera"),
        };

        const first = yield* Effect.gen(function* () {
          const options = yield* UiConfiguration;

          yield* options.change(set("conversation.timeFormat", "HH:mm:ss"), 0);
          yield* journal.append(retry);
          yield* options.change(set("theme", "light"), undefined);

          const stale = yield* options
            .change(unset("conversation.timeFormat"), 1)
            .pipe(Effect.flip);

          return { inForce: yield* options.inForce, stale };
        }).pipe(Effect.provide(layer));

        const again = yield* UiConfiguration.use((options) => options.inForce).pipe(
          Effect.provide(layer)
        );

        return { again, first };
      }).pipe(Effect.provide(quiet))
    );

    expect(result).toStrictEqual({
      again: {
        options: {
          aliases: [],
          "conversation.activity": "all",
          "conversation.colors": "theme",
          "conversation.dateFormat": "full",
          "conversation.layout": "columns",
          "conversation.maxWidth": "none",
          "conversation.nickBrackets": true,
          "conversation.nickPrefix": true,
          "conversation.nickWidth": 16,
          "conversation.spacing": 0.3,
          "conversation.timeFormat": "HH:mm:ss",
          font: "system",
          "font.lineHeight": 1.45,
          "font.size": 14,
          "input.enter": "send",
          "input.nickSuffix": ": ",
          "input.spellcheck": true,
          logs: "info",
          "members.width": 18,
          previews: "off",
          "previews.conversations": {},
          "sidebar.networks": [],
          "sidebar.order": [],
          "sidebar.pinned": [],
          theme: "light",
          "theme.dark": "dark",
          "theme.imported": [],
          "theme.light": "light",
          "unread.markRead": "latest",
          "unread.muted": [],
          "unread.quietBots": false,
        },
        sequence: 3,
      },
      first: {
        inForce: {
          options: {
            aliases: [],
            "conversation.activity": "all",
            "conversation.colors": "theme",
            "conversation.dateFormat": "full",
            "conversation.layout": "columns",
            "conversation.maxWidth": "none",
            "conversation.nickBrackets": true,
            "conversation.nickPrefix": true,
            "conversation.nickWidth": 16,
            "conversation.spacing": 0.3,
            "conversation.timeFormat": "HH:mm:ss",
            font: "system",
            "font.lineHeight": 1.45,
            "font.size": 14,
            "input.enter": "send",
            "input.nickSuffix": ": ",
            "input.spellcheck": true,
            logs: "info",
            "members.width": 18,
            previews: "off",
            "previews.conversations": {},
            "sidebar.networks": [],
            "sidebar.order": [],
            "sidebar.pinned": [],
            theme: "light",
            "theme.dark": "dark",
            "theme.imported": [],
            "theme.light": "light",
            "unread.markRead": "latest",
            "unread.muted": [],
            "unread.quietBots": false,
          },
          sequence: 3,
        },
        stale: new UiChangedSince({ sequence: 3 }),
      },
    });
  });

  it("replays a Journal holding Previews as text or links only, and the options removed since, reading the old choices as off", async () => {
    const one = "00000000000002-00000000-00000000";
    const two = "00000000000003-00000000-00000000";

    const replayed = async (previews: string) =>
      await Effect.runPromise(
        Effect.gen(function* () {
          const journal = yield* makeMemoryJournal;

          for (const change of [
            set("previews", "on"),
            set("previews.conversations", { [one]: "text", [two]: "on" }),
            set("previews.start", "closed"),
            set("previews.mediaHeight", "large"),
            set("previews.animate", false),
            set("previews.players", ["player.vimeo.com"]),
            set("previews", previews),
            set("theme", "light"),
          ]) {
            yield* journal.append({ _tag: "Change", change });
          }

          const { options, sequence } = yield* UiConfiguration.use((ui) => ui.inForce).pipe(
            Effect.provide(
              layerUiConfiguration.pipe(Layer.provide(Layer.succeed(Journal, journal)))
            )
          );

          return {
            conversations: options["previews.conversations"],
            names: Object.keys(options).filter((name) => name.startsWith("previews")),
            previews: options.previews,
            sequence,
            theme: options.theme,
          };
        }).pipe(Effect.provide(quiet))
      );

    const off = {
      conversations: { [one]: "off", [two]: "on" },
      names: ["previews", "previews.conversations"],
      previews: "off",
      sequence: 8,
      theme: "light",
    };

    expect([await replayed("text"), await replayed("links only")]).toStrictEqual([off, off]);
  });

  it("lets exactly one of two changes made from the same options through, however long the first append takes", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const journal = yield* makeMemoryJournal;
        const appending = yield* Deferred.make<undefined>();
        const release = yield* Deferred.make<undefined>();

        // The first append waits until released, so the second change is made meanwhile.
        const held = {
          ...journal,
          append: (record: JournalRecord) =>
            Deferred.isDone(appending).pipe(
              Effect.flatMap((started) =>
                started
                  ? journal.append(record)
                  : Deferred.succeed(appending, undefined).pipe(
                      Effect.andThen(Deferred.await(release)),
                      Effect.andThen(journal.append(record))
                    )
              )
            ),
        };

        const layer = layerUiConfiguration.pipe(Layer.provide(Layer.succeed(Journal, held)));

        return yield* Effect.gen(function* () {
          const options = yield* UiConfiguration;

          const first = yield* Effect.forkChild(
            options.change(set("conversation.timeFormat", "HH:mm:ss"), 0)
          );

          yield* Deferred.await(appending);
          const second = yield* Effect.forkChild(options.change(set("theme", "dark"), 0));

          yield* Effect.yieldNow;
          yield* Deferred.succeed(release, undefined);

          const outcomes = { first: yield* Fiber.await(first), second: yield* Fiber.await(second) };

          const changes = (yield* Stream.runCollect(journal.read({}))).flatMap(({ record }) =>
            record._tag === "Change" && "option" in record.change
              ? [`${record.change._tag} ${record.change.option}`]
              : []
          );

          return { changes, ...outcomes };
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(quiet))
    );

    expect(result).toStrictEqual({
      changes: ["UiSet conversation.timeFormat"],
      first: Exit.succeed(1),
      second: Exit.fail(new UiChangedSince({ sequence: 1 })),
    });
  });
});
