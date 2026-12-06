import { describe, expect, it } from "vitest";

import { Instant } from "../ids.ts";
import { play } from "./play.ts";
import { configured, registered } from "./preludes.ts";
import { scripted } from "./scripted.ts";
import { failure, toy } from "./test-clients.ts";

const base = configured();
const client = toy();

const floor = registered(base);

describe("a mismatch", () => {
  it("shows an output that was not written", () => {
    expect(
      failure(() =>
        play(client, { configuration: base, transcript: floor.replace(">> CAP LS 302\n", "") })
      )
    ).toContain("  == opened\n+ >> CAP LS 302\n  >> NICK iirc");
  });
});

describe("the Ignored rule", () => {
  const early = "<< :irc.test NOTICE * :too soon\n";

  it("fails an Ignored that is not written", () => {
    expect(
      failure(() =>
        play(client, {
          configuration: base,
          transcript: `!! configure\n-> dial irc.test:6697 tls\n${early}`,
        })
      )
    ).toContain(`  ${early}+ ?? ignored NotNow Received`);
  });

  it("does not let an Ignored be skipped to reach a later News", () => {
    const twice = scripted([
      {
        news: [
          { _tag: "Ignored", reason: { _tag: "Malformed", command: "MODE" } },
          { _tag: "SessionBegan", at: Instant.make(1_767_225_600_000), nick: "iirc" },
        ],
        when: "Configured",
      },
    ]);

    expect(
      failure(() =>
        play(twice, { configuration: base, transcript: "!! configure\n?? session-began iirc\n" })
      )
    ).toContain("+ ?? ignored Malformed MODE");
    expect(
      play(twice, {
        configuration: base,
        transcript: "!! configure\n?? ignored Malformed MODE\n?? session-began iirc\n",
      }).ignored
    ).toHaveLength(1);
  });
});

describe("the fake clock", () => {
  const registering =
    "!! configure\n-> dial irc.test:6697 tls\n== opened\n>> CAP LS 302\n>> NICK iirc\n>> USER iirc 0 * iirc\n";

  it("fails a timer's output that is not written", () => {
    expect(
      failure(() => play(client, { configuration: base, transcript: `${registering}+30s\n` }))
    ).toContain("  +30s\n+ -> hangup");
  });
});

describe("registration", () => {
  it("refuses to request a cap the Ircd does not offer", () => {
    expect(
      failure(() => registered(base, { offered: ["multi-prefix"], requested: ["sasl"] }))
    ).toBe("TypeError: a prelude requests caps the Ircd does not offer: sasl");
  });
});

describe("the timer table", () => {
  it("agrees with the Client for a timer that fired and was set again", () => {
    const played = play(client, {
      configuration: base,
      transcript: `${floor}+60s\n>> PRIVMSG iirc ping\n`,
    });

    expect(played.timers).toStrictEqual(client.inspect(played.state).timers);
  });
});
