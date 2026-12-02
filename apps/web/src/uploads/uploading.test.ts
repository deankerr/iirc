// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Authorization, DaemonApi, TimelineId, Upload } from "@iirc/api";
import { draftOf, initialComposers, reduceComposers } from "@iirc/frontend/composer";
import type { Place } from "@iirc/frontend/composer";
import { Deferred, Duration, Effect, Fiber, Layer, Queue, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";
import { AtomRegistry } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { vi } from "vitest";

import { DaemonClient } from "../app/daemon-client.ts";
import { runtime } from "../app/runtime.ts";
import { setComposers } from "../composer/atoms.ts";
import { composerState } from "../composer/composer-state.ts";
import { listing } from "./list.ts";
import { failureText, retryable, stallWindow } from "./model.ts";
import { uploadingState } from "./state.ts";
import { Uploader } from "./uploader.ts";
import type { Sent, UploaderPort } from "./uploader.ts";
import { addFilesTo, removeFromMessage, renameUpload, retryUpload } from "./uploading.ts";

const place: Place = Schema.decodeSync(TimelineId)("00000000000002-00000000-00000000");

/** Where the stand-in Daemon is. */
const daemon = "https://daemon.test";

/** The client side of the sign-in check, which a browser's cookie answers by itself. */
const signedIn = HttpApiMiddleware.layerClient(Authorization, ({ next, request }) => next(request));

/**
 * An Upload as the Daemon answers it.
 * @param id - Its id.
 * @param name - Its name.
 * @returns It.
 */
const uploadOf = (id: string, name: string) =>
  Schema.decodeSync(Upload)({
    hasThumbnail: false,
    id,
    link: `https://f.test/${id}/${name}`,
    name,
    size: 5,
    type: "text/plain",
    uploadedAt: 1_700_000_000_000,
  });

/**
 * A Daemon's answer of an Upload, as the Uploader hands it back.
 * @param id - Its id.
 * @param name - Its name.
 * @returns What came back.
 */
const keptAs = (id: string, name: string): Sent => ({
  body: JSON.stringify(Schema.encodeSync(Upload)(uploadOf(id, name))),
  status: 200,
});

/** One file the stand-in Uploader was asked to send, and how the test answers it. */
interface Sending {
  readonly file: Blob;
  readonly url: string;
  readonly progress: (loaded: number, total: number) => void;
  readonly answer: Deferred.Deferred<Sent>;
  /** Whether the send was stopped before it was answered, which aborts a browser's request. */
  readonly stopped: Deferred.Deferred<true>;
}

/**
 * A page with a draft, a stand-in Daemon that says Uploads are on up to `maxSize`, and a
 * stand-in Uploader that hands each send to the test to answer.
 * @param text - The draft.
 * @param largest - The largest file the Daemon takes, until the test changes it, or none for
 *   a Daemon that never says whether Uploads are on.
 * @returns The page, and what it asked the Daemon and the Uploader.
 */
const page = (text: string, largest: number | null = 1000) =>
  Effect.gen(function* () {
    const asked: string[] = [];
    let maxSize = largest;
    const sends = yield* Queue.unbounded<Sending>();

    const network = HttpClient.make((request, url) => {
      asked.push(`${request.method} ${url.pathname}`);

      if (url.pathname === "/api/uploads/status") {
        return maxSize === null
          ? Effect.never
          : Effect.succeed(
              HttpClientResponse.fromWeb(request, Response.json({ _tag: "On", maxSize }))
            );
      }

      if (url.pathname === "/api/uploads" && request.method === "GET") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, Response.json({ next: null, uploads: [] }))
        );
      }

      if (request.method === "PATCH") {
        const id = url.pathname.split("/").at(-1) ?? "";

        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(Schema.encodeSync(Upload)(uploadOf(id, "renamed.txt")))
          )
        );
      }

      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }))
      );
    });

    const uploader: UploaderPort = {
      send: (file, url, progress) =>
        Effect.gen(function* () {
          const sending: Sending = {
            answer: yield* Deferred.make<Sent>(),
            file,
            progress,
            stopped: yield* Deferred.make<true>(),
            url,
          };

          Queue.offerUnsafe(sends, sending);

          return yield* Deferred.await(sending.answer).pipe(
            Effect.onInterrupt(() => Deferred.succeed(sending.stopped, true))
          );
        }),
    };

    const client = yield* HttpApiClient.make(DaemonApi, { baseUrl: daemon }).pipe(
      Effect.provide(signedIn),
      Effect.provideService(HttpClient.HttpClient, network)
    );

    // The Uploads view's reads reach the same Daemon.
    const registry = AtomRegistry.make({
      initialValues: [[runtime.layer, Layer.succeed(DaemonClient, client)]],
    });

    registry.set(
      composerState,
      reduceComposers(initialComposers, { _tag: "Edited", text, timeline: place })
    );

    /**
     * Runs one of the Composer's Effects on this page, in a fiber of its own.
     * @param effect - It.
     * @returns Its fiber.
     */
    const run = <A, E>(effect: Effect.Effect<A, E, DaemonClient>) =>
      effect.pipe(
        Effect.provideService(DaemonClient, client),
        Effect.provideService(Uploader, uploader),
        Effect.forkChild
      );

    return {
      asked,
      /**
       * Each file pending, as the Owner sees it.
       * @returns Its name, where it stands, and why it failed, in words.
       */
      files: () =>
        registry.get(uploadingState).pending.map((one) => ({
          failure: failureText({
            ...one,
            failure: one.stage._tag === "Failed" ? one.stage.failure : undefined,
          }),
          name: one.name,
          stage: one.stage._tag,
        })),
      /**
       * The Daemon's size limit changes.
       * @param to - The largest file it takes now.
       */
      limit: (to: number) => {
        maxSize = to;
      },
      registry,
      run,
      /** The next file the Uploader was asked to send, once it is. */
      sent: Queue.take(sends),
      /**
       * The draft, as the Owner sees it.
       * @returns Its text.
       */
      text: () => draftOf(registry.get(composerState), place).text,
      /**
       * The Owner types, so the draft's text changes under the files pending.
       * @param after - The text after.
       */
      typed: (after: string) => {
        setComposers(
          registry,
          reduceComposers(registry.get(composerState), {
            _tag: "Edited",
            text: after,
            timeline: place,
          })
        );
      },
      /** How many sends the Uploader was asked for that the test has not taken. */
      unsent: Queue.size(sends),
    };
  });

/**
 * A file of some bytes.
 * @param name - Its name.
 * @param size - How many bytes.
 * @returns It.
 */
const fileOf = (name: string, size = 5) =>
  new File(["x".repeat(size)], name, { type: "text/plain" });

describe("uploading from the composer", () => {
  it.effect("puts a file's link where the caret was, whatever was typed meanwhile", () =>
    Effect.gen(function* () {
      const it = yield* page("look there");

      const adding = yield* it.run(
        addFilesTo(it.registry, {
          anchor: 4,
          files: [fileOf("cat.txt")],
          place,
          text: "look there",
        })
      );

      const sending = yield* it.sent;

      it.typed("oh look there");
      it.typed("oh look there, a cat");
      yield* Deferred.succeed(sending.answer, keptAs("0123456789abcdef", "cat.txt"));
      yield* Fiber.join(adding);

      expect({ files: it.files(), text: it.text() }).toStrictEqual({
        files: [{ failure: undefined, name: "cat.txt", stage: "Kept" }],
        text: "oh look https://f.test/0123456789abcdef/cat.txt there, a cat",
      });
    })
  );

  it.effect("refuses a file over the limit before the Uploader is asked to send it", () =>
    Effect.gen(function* () {
      const it = yield* page("", 5);

      yield* Fiber.join(
        yield* it.run(
          addFilesTo(it.registry, { anchor: 0, files: [fileOf("big.txt", 6)], place, text: "" })
        )
      );

      // What the Uploader is asked to send next is the file after it, so it never was.
      yield* it.run(
        addFilesTo(it.registry, { anchor: 0, files: [fileOf("small.txt", 5)], place, text: "" })
      );
      const next = yield* it.sent;

      expect({ files: it.files()[0], next: next.url }).toStrictEqual({
        files: { failure: "big.txt is 6 B, over the 5 B limit.", name: "big.txt", stage: "Failed" },
        next: "/api/uploads?name=small.txt",
      });
    })
  );

  it.effect(
    "says why a file failed, and a retry sends the same bytes again, its link where it was added",
    () =>
      Effect.gen(function* () {
        const it = yield* page("look there");
        const picked = fileOf("cat.txt");

        const adding = yield* it.run(
          addFilesTo(it.registry, { anchor: 4, files: [picked], place, text: "look there" })
        );

        yield* Deferred.succeed((yield* it.sent).answer, {
          body: JSON.stringify({ _tag: "StorageUnavailable", reason: "refused" }),
          status: 503,
        });
        yield* Fiber.join(adding);

        const failed = it.files();
        const key = it.registry.get(uploadingState).pending[0]?.key ?? "";

        it.typed("oh look there");

        const retrying = yield* it.run(retryUpload(it.registry, key));
        const again = yield* it.sent;

        yield* Deferred.succeed(again.answer, keptAs("0123456789abcdef", "cat.txt"));
        yield* Fiber.join(retrying);

        expect({ failed, same: again.file === picked, text: it.text() }).toStrictEqual({
          failed: [
            {
              failure:
                "The storage that keeps uploads could not be reached, so cat.txt was not kept.",
              name: "cat.txt",
              stage: "Failed",
            },
          ],
          same: true,
          text: "oh look https://f.test/0123456789abcdef/cat.txt there",
        });
      })
  );

  it.effect("asks again whether a file fits before a retry sends it", () =>
    Effect.gen(function* () {
      const it = yield* page("");

      const adding = yield* it.run(
        addFilesTo(it.registry, { anchor: 0, files: [fileOf("cat.txt")], place, text: "" })
      );

      yield* Deferred.succeed((yield* it.sent).answer, {
        body: JSON.stringify({ _tag: "StorageUnavailable", reason: "refused" }),
        status: 503,
      });
      yield* Fiber.join(adding);
      it.limit(4);

      const key = it.registry.get(uploadingState).pending[0]?.key ?? "";

      yield* Fiber.join(yield* it.run(retryUpload(it.registry, key)));

      expect({ files: it.files(), unsent: yield* it.unsent }).toStrictEqual({
        files: [
          { failure: "cat.txt is 5 B, over the 4 B limit.", name: "cat.txt", stage: "Failed" },
        ],
        unsent: 0,
      });
    })
  );

  it.effect("gives up on a Daemon that never says whether uploads are on, and offers a retry", () =>
    Effect.gen(function* () {
      const it = yield* page("", null);

      const adding = yield* it.run(
        addFilesTo(it.registry, { anchor: 0, files: [fileOf("cat.txt")], place, text: "" })
      );

      // The window starts once the Daemon was asked.
      while (!it.asked.includes("GET /api/uploads/status")) {
        // oxlint-disable-next-line no-await-in-loop -- waits for a condition, not a duration
        yield* Effect.yieldNow;
      }

      yield* TestClock.adjust(stallWindow);
      yield* Fiber.join(adding);

      const [file] = it.registry.get(uploadingState).pending;

      expect({
        files: it.files(),
        retryable: file?.stage._tag === "Failed" && retryable(file.stage.failure),
      }).toStrictEqual({
        files: [
          {
            failure: "The daemon did not answer, so cat.txt was not sent.",
            name: "cat.txt",
            stage: "Failed",
          },
        ],
        retryable: true,
      });
    })
  );
});

/**
 * A file sent that the Daemon never answers, the browser saying some was sent at once, and
 * then, just short of the stall window, saying more was, saying the same again, or saying
 * nothing, and where it stands just short of the window after.
 * @param later - How much the browser said was sent just short of the window, if it did.
 * @returns Where it stands, and whether its send was stopped.
 */
const stalledAfter = (later: number | undefined) =>
  Effect.gen(function* () {
    const it = yield* page("");
    const short = Duration.subtract(stallWindow, Duration.seconds(1));

    yield* it.run(
      addFilesTo(it.registry, { anchor: 0, files: [fileOf("cat.txt")], place, text: "" })
    );

    const sending = yield* it.sent;

    sending.progress(1, 5);
    yield* TestClock.adjust(short);

    if (later !== undefined) {
      sending.progress(later, 5);
    }

    yield* TestClock.adjust(short);

    return {
      files: it.files().map((one) => one.stage),
      stopped: yield* Deferred.isDone(sending.stopped),
    };
  });

describe("a stalled upload", () => {
  it.effect("stops once nothing more was sent for the window, and says so", () =>
    Effect.gen(function* () {
      const it = yield* page("");

      yield* it.run(
        addFilesTo(it.registry, { anchor: 0, files: [fileOf("cat.txt")], place, text: "" })
      );

      const sending = yield* it.sent;

      yield* TestClock.adjust(stallWindow);

      expect({ files: it.files(), stopped: yield* Deferred.isDone(sending.stopped) }).toStrictEqual(
        {
          files: [
            {
              failure:
                "Nothing more of cat.txt was sent for 30 seconds, so its upload was stopped.",
              name: "cat.txt",
              stage: "Failed",
            },
          ],
          stopped: true,
        }
      );
    })
  );

  it.effect("waits a window again only once more was sent", () =>
    Effect.gen(function* () {
      const still = yield* stalledAfter(undefined);
      const same = yield* stalledAfter(1);
      const more = yield* stalledAfter(2);

      expect({ more, same, still }).toStrictEqual({
        more: { files: ["Sending"], stopped: false },
        same: { files: ["Failed"], stopped: true },
        still: { files: ["Failed"], stopped: true },
      });
    })
  );
});

describe("the Uploads list", () => {
  it.effect("is read again once a file is kept, and once it is renamed", () =>
    Effect.gen(function* () {
      const it = yield* page("look");
      const reads = () => it.asked.filter((one) => one === "GET /api/uploads").length;

      /**
       * Waits until the list was read as many times as given.
       * @param times - How many.
       * @returns Once it was.
       */
      const readTimes = (times: number) =>
        Effect.promise(async () => {
          await vi.waitFor(() => {
            expect(reads()).toBe(times);
          });
        });

      it.registry.mount(listing);
      yield* readTimes(1);

      const adding = yield* it.run(
        addFilesTo(it.registry, { anchor: 4, files: [fileOf("cat.txt")], place, text: "look" })
      );

      yield* Deferred.succeed((yield* it.sent).answer, keptAs("0123456789abcdef", "cat.txt"));
      yield* Fiber.join(adding);
      yield* readTimes(2);

      const key = it.registry.get(uploadingState).pending[0]?.key ?? "";

      yield* Fiber.join(yield* it.run(renameUpload(it.registry, key, "renamed.txt")));
      yield* readTimes(3);
    })
  );
});

describe("removing a file kept from this message", () => {
  it.effect("takes its link out of the draft, and asks nothing of the Daemon", () =>
    Effect.gen(function* () {
      const it = yield* page("look");

      for (const [name, id] of [
        ["a.txt", "aaaaaaaaaaaaaaaa"],
        ["b.txt", "bbbbbbbbbbbbbbbb"],
      ] as const) {
        const adding = yield* it.run(
          addFilesTo(it.registry, { anchor: 4, files: [fileOf(name)], place, text: it.text() })
        );

        yield* Deferred.succeed((yield* it.sent).answer, keptAs(id, name));
        yield* Fiber.join(adding);
      }

      const [a, b] = it.registry.get(uploadingState).pending.map((one) => one.key);
      const before = it.asked.length;

      removeFromMessage(it.registry, a ?? "");
      // What is asked of the Daemon next is the rename, so the removal asked nothing.
      yield* Fiber.join(yield* it.run(renameUpload(it.registry, b ?? "", "renamed.txt")));

      expect({ asked: it.asked.slice(before), text: it.text() }).toStrictEqual({
        asked: ["PATCH /api/uploads/bbbbbbbbbbbbbbbb"],
        text: "look https://f.test/bbbbbbbbbbbbbbbb/renamed.txt",
      });
    })
  );
});
