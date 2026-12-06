import { Result, Schema } from "effect";
import { describe, expect, it } from "vitest";

import type { AccountExtban } from "./isupport.ts";
import { accountBanMask, bannedAccount, globMatches, UserMask } from "./mask.ts";

const parse = Schema.decodeUnknownResult(UserMask);

describe("a mask of a User", () => {
  it.each([
    "nick!user@host",
    "*!*@*",
    "spam*!*@*.example.test",
    "n?ck!~u@2001:db8::1",
    "[x]!a@b",
    "a!b@c".padEnd(255, "d"),
  ])("takes %s", (text) => {
    expect(Result.isSuccess(parse(text))).toBeTruthy();
  });

  it.each([
    ["no !", "nick@host"],
    ["no @", "nick!user"],
    ["@ before !", "nick@host!user"],
    ["a second !", "a!b!c@d"],
    ["a second @", "a!b@c@d"],
    ["an empty nick", "!u@h"],
    ["an empty user", "n!@h"],
    ["an empty host", "n!u@"],
    ["empty", ""],
    ["a space", "n!u@ho st"],
    ["a comma", "n!u@a,b"],
    ["NUL", "n!u@h\0"],
    ["CR", "n!u@h\r"],
    ["LF", "n!u@h\n"],
    ["a control", "n!u\u0007@h"],
    ["DEL", "n!u@h\u007F"],
    ["256 characters", "a!b@c".padEnd(256, "d")],
  ])("refuses one with %s", (_why, text) => {
    expect(Result.isFailure(parse(text))).toBeTruthy();
  });
});

describe(globMatches, () => {
  it("matches a text whole, and not a part", () => {
    expect([
      globMatches("peer!~user@host.test", "peer!~user@host.test"),
      globMatches("pee!~user@host.test", "peer!~user@host.test"),
      globMatches("peer!~user@host.tes", "peer!~user@host.test"),
      globMatches("Peer!~user@host.test", "peer!~user@host.test"),
    ]).toStrictEqual([true, false, false, false]);
  });

  it("lets * stand for any run of characters, none included", () => {
    expect([
      globMatches("*", "#iirc"),
      globMatches("#*c", "#iirc"),
      globMatches("#iirc*", "#iirc"),
      globMatches("*.org", "#iirc"),
      globMatches("#i*irc", "#iirc"),
      globMatches("*i*i*", "#iirc"),
    ]).toStrictEqual([true, true, true, false, true, true]);
  });

  it("lets ? stand for exactly one character, however it is written", () => {
    expect([
      globMatches("#iir?", "#iirc"),
      globMatches("#ii?", "#iirc"),
      globMatches("#iirc?", "#iirc"),
      globMatches("?", "😀"),
    ]).toStrictEqual([true, false, false, true]);
  });

  it("stays fast on a pattern built to backtrack", () => {
    // A walk that backtracks without bound never ends on this, and the test with it.
    expect(globMatches(`${"*a".repeat(60)}*b`, "a".repeat(400))).toBeFalsy();
  });
});

describe("a ban by account", () => {
  const long: AccountExtban = { names: ["account", "a"], prefix: "~" };
  const short: AccountExtban = { names: ["R"], prefix: "$" };
  const bare: AccountExtban = { names: ["a"], prefix: "" };

  it.each([
    [long, "bob", "~account:bob"],
    [short, "bob", "$R:bob"],
    [bare, "bob", "a:bob"],
    [long, "a:b", "~account:a:b"],
    [long, "bob\u00E9", "~account:bob\u00E9"],
  ])("builds the mask of %o for %s", (extban, account, expected) => {
    expect(accountBanMask(extban, account)).toBe(expected);
  });

  it.each([
    ["empty", ""],
    ["starting with a colon", ":bob"],
    ["a space", "bo b"],
    ["a comma", "a,b"],
    ["a star, which would ban everyone", "*"],
    ["a star inside", "b*b"],
    ["a question mark", "b?b"],
    ["CR", "bob\r"],
    ["LF", "bob\nMODE #c +o me"],
    ["NUL", "bo\0b"],
    ["a C0 control", "bo\u0007b"],
    ["DEL", "bo\u007Fb"],
    ["a fullwidth star, which an Ircd may normalize to `*`", "\uFF0A"],
    ["a fullwidth comma", "a\uFF0Cb"],
    ["an ideographic space", "a\u3000b"],
    ["starting with a fullwidth colon", "\uFF1Abob"],
  ])("refuses an account that is %s", (_why, account) => {
    expect(accountBanMask(long, account)).toBeUndefined();
  });

  it("reads the account back from a mask it built, whichever name was used", () => {
    for (const extban of [long, short, bare]) {
      expect(bannedAccount(extban, accountBanMask(extban, "bob") ?? "")).toBe("bob");
    }

    expect(bannedAccount(long, "~a:bob")).toBe("bob");
  });

  it.each([
    ["an ordinary mask", "bob!*@*"],
    ["a different prefix", "$account:bob"],
    ["a prefix with a name the Ircd did not give", "~other:bob"],
    ["no account", "~account:"],
    ["no colon", "~account"],
    ["a name that only starts like one", "~accounts:bob"],
    ["no prefix, where one is needed", "account:bob"],
    ["empty", ""],
  ])("reads no account from %s", (_why, mask) => {
    expect(bannedAccount(long, mask)).toBeUndefined();
  });

  it("keeps a colon inside the account", () => {
    expect(bannedAccount(long, "~account:a:b")).toBe("a:b");
  });
});
