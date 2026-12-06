import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { holds, transportLaws } from "../testing/index.ts";
import { makeCertificate, makeLoopbackHarness } from "./testing/loopback.ts";

const certificate = makeCertificate("irc.test");

describe("the Bun Transport", () => {
  it.each(transportLaws)("$name", async (law) => {
    await expect(
      Effect.runPromise(Effect.asVoid(holds(law, makeLoopbackHarness({ certificate }))))
    ).resolves.toBeUndefined();
  });
});
