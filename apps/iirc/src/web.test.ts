import { hostsFramed, hostsRead } from "@iirc/link-rules";
import { describe, expect, it } from "vitest";

import { contentSecurityPolicy } from "./web.ts";

describe(contentSecurityPolicy, () => {
  // A host the rules read from or frame that the policy left out would show no Preview, and
  // one the policy named beyond them would let the page reach a host no rule needs.
  it("connects to and frames exactly the hosts the link rules give", () => {
    const directives = new Map(
      contentSecurityPolicy.split("; ").map((directive) => {
        const [name = "", ...sources] = directive.split(" ");

        return [name, sources] as const;
      })
    );

    expect({
      connect: directives.get("connect-src"),
      frame: directives.get("frame-src"),
    }).toStrictEqual({
      connect: ["'self'", ...hostsRead.map((host) => `https://${host}`)],
      frame: hostsFramed.map((host) => `https://${host}`),
    });
  });
});
