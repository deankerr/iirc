import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { credentialsOf, NetworkConfiguration } from "./configuration.ts";

const base = {
  bot: false,
  channels: [],
  commands: [],
  declined: [],
  enabled: true,
  fallbackEncoding: "windows-1252",
  identify: { _tag: "None" },
  login: { _tag: "None" },
  nicks: ["iirc"],
  oper: { _tag: "None" },
  realname: "iirc",
  servers: [{ host: "irc.test", port: 6697, tls: true }],
  tls: { _tag: "None" },
  userModes: "",
  username: "iirc",
  whoOnJoin: true,
};

const decode = Schema.decodeUnknownSync(NetworkConfiguration);

const sasl = {
  _tag: "Sasl",
  account: "iirc",
  mechanism: "auto",
  password: "sasl",
  required: false,
};

describe("the Credentials a Configuration names", () => {
  it("include a client certificate's, and an External login names none of its own", () => {
    const configuration = decode({
      ...base,
      login: { _tag: "External", required: true },
      tls: { _tag: "Certificate", certificate: "cert" },
    });

    expect(credentialsOf(configuration)).toStrictEqual(new Set(["cert"]));
  });

  it("include an operator login's", () => {
    const configuration = decode({
      ...base,
      oper: { _tag: "Login", name: "admin", password: "operpw" },
    });

    expect(credentialsOf(configuration)).toStrictEqual(new Set(["operpw"]));
  });

  it("are its password, its SASL login's, and each Channel's key, once each", () => {
    const configuration = decode({
      ...base,
      channels: [{ name: "#a" }, { key: "shared", name: "#b" }, { key: "shared", name: "#c" }],
      login: sasl,
      password: "pass",
    });

    expect(credentialsOf(configuration)).toStrictEqual(new Set(["pass", "sasl", "shared"]));
  });

  it("include the one told to a service, beside a SASL login's", () => {
    const configuration = decode({
      ...base,
      identify: { _tag: "Service", password: "nickserv", service: "NickServ", wait: 5 },
      login: sasl,
    });

    expect(credentialsOf(configuration)).toStrictEqual(new Set(["nickserv", "sasl"]));
  });
});

describe("a Configuration", () => {
  it("is refused when it logs in with EXTERNAL and names no client certificate", () => {
    expect(() => decode({ ...base, login: { _tag: "External", required: false } })).toThrow(
      "login external needs tls.certificate"
    );
  });

  it("is refused with a Line of the Owner's own that /quote would not send", () => {
    expect(() => decode({ ...base, commands: ["PASS secret"] })).toThrow("/quote");
  });
});
