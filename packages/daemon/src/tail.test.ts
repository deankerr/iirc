/** The Tail: how many lines it holds, and where each line goes. */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Logger, Redacted, Stream } from "effect";
import { TestClock, TestConsole } from "effect/testing";

import { layerLogger } from "./daemon.ts";
import { Tail, layerTail, layerTailLogging, tailCapacity } from "./tail.ts";

describe("the Tail's size", () => {
  it("holds the last 4096 lines, dropping the oldest, and numbers on", async () => {
    const lines = await Effect.runPromise(
      Effect.gen(function* () {
        const tail = yield* Tail;

        yield* Effect.forEach(
          Array.from({ length: tailCapacity + 1 }, (_, index) => index + 1),
          (number) => Effect.logInfo(`line ${number}`)
        ).pipe(Effect.provide(Logger.layer([tail.logger])));

        return (yield* tail.read).lines;
      }).pipe(Effect.provide(layerTail("0.0.0")))
    );

    expect(tailCapacity).toBe(4096);
    expect(lines).toHaveLength(4096);
    expect([lines[0]?.n, lines[0]?.message, lines.at(-1)?.n, lines.at(-1)?.message]).toStrictEqual([
      2,
      "line 2",
      4097,
      "line 4097",
    ]);
  });
});

describe("where a line goes", () => {
  it("sends Debug to the Tail only, and Info to both, to stderr as logfmt", async () => {
    const { errors, expected, lines } = await Effect.runPromise(
      Effect.gen(function* () {
        const tail = yield* Tail;
        const expected: string[] = [];

        // What logfmt makes of each Info line, from the same options the loggers are given.
        const oracle = Logger.make((options) => {
          if (options.logLevel === "Info") {
            expected.push(Logger.formatLogFmt.log(options));
          }
        });

        yield* Effect.gen(function* () {
          yield* Effect.logDebug("quiet");
          yield* Effect.logInfo("loud").pipe(Effect.annotateLogs({ it: "is" }));
        }).pipe(Effect.provide(Logger.layer([oracle], { mergeWithExisting: true })));

        return {
          errors: yield* TestConsole.errorLines,
          expected,
          lines: (yield* tail.read).lines,
        };
      }).pipe(
        // As the Daemon is run: its logger is the one in force outside the Tail's.
        Effect.provide(
          layerTailLogging("0.0.0").pipe(
            Layer.provideMerge(layerLogger),
            Layer.provideMerge(TestConsole.layer)
          )
        )
      )
    );

    expect(lines.map(({ level, message }) => [level, message])).toStrictEqual([
      ["Info", expect.any(String)],
      ["Debug", "quiet"],
      ["Info", "loud"],
    ]);

    // The start line, then the Info line, and not the Debug one between them.
    expect(errors).toHaveLength(2);
    expect(errors.at(-1)).toBe(expected[0]);
  });
});

describe("what a line keeps", () => {
  it.effect("keeps the span it was logged inside, and how long that had run", () =>
    Effect.gen(function* () {
      const tail = yield* Tail;

      yield* Effect.gen(function* () {
        yield* Effect.logInfo("outside");
        yield* Effect.gen(function* () {
          yield* Effect.logInfo("received");
          yield* TestClock.adjust("250 millis");
          yield* Effect.logInfo("stored").pipe(Effect.withSpan("store"));
          yield* Effect.logInfo("done");
        }).pipe(Effect.withSpan("upload"));
      }).pipe(Effect.provide(Logger.layer([tail.logger])));

      const lines = yield* tail.follow().pipe(Stream.take(4), Stream.runCollect);

      expect(lines.map(({ message, span }) => [message, span])).toStrictEqual([
        ["outside", undefined],
        ["received", { duration: 0, name: "upload" }],
        ["stored", { duration: 0, name: "store" }],
        ["done", { duration: 250, name: "upload" }],
      ]);
    }).pipe(Effect.provide(layerTail("0.0.0")))
  );

  it.effect("keeps a span's whole duration for a line a fiber logs after the span ended", () =>
    Effect.gen(function* () {
      const tail = yield* Tail;

      yield* Effect.gen(function* () {
        const later = yield* Effect.logInfo("after").pipe(
          Effect.delay("250 millis"),
          Effect.forkDetach,
          Effect.withSpan("request")
        );

        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(later);
      }).pipe(Effect.provide(Logger.layer([tail.logger])));

      const [line] = (yield* tail.read).lines;

      expect(line?.span).toStrictEqual({ duration: 0, name: "request" });
    }).pipe(Effect.provide(layerTail("0.0.0")))
  );

  it.effect("keeps each annotation as a field: as logged, or as its text", () =>
    Effect.gen(function* () {
      const tail = yield* Tail;

      yield* Effect.logInfo("stored").pipe(
        Effect.annotateLogs({
          big: 1n,
          bucket: Redacted.make("hidden"),
          empty: null,
          kept: true,
          name: "IMG_4821.jpg",
          nan: Number.NaN,
          size: 1_312_004,
          type: { from: "image/heic" },
        }),
        Effect.provide(Logger.layer([tail.logger]))
      );

      const [line] = (yield* tail.read).lines;

      expect(line?.annotations).toStrictEqual({
        big: "1n",
        bucket: "<redacted>",
        empty: null,
        kept: true,
        name: "IMG_4821.jpg",
        nan: "NaN",
        size: 1_312_004,
        type: '{"from":"image/heic"}',
      });
    }).pipe(Effect.provide(layerTail("0.0.0")))
  );
});
