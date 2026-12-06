import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { holds, transportLaws } from "./laws.ts";
import { makeMemoryTransport } from "./memory-transport.ts";

describe("the in-memory Transport", () => {
  it.each(transportLaws)("$name", async (law) => {
    await expect(
      Effect.runPromise(Effect.asVoid(holds(law, makeMemoryTransport)))
    ).resolves.toBeUndefined();
  });
});
