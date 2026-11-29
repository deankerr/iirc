import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { credentialsOf, Login, NetworkConfiguration } from "./configuration.ts";

describe("highlight words", () => {
  const old = {
    channels: [],
    declined: [],
    enabled: true,
    fallbackEncoding: "windows-1252",
    login: { _tag: "None" },
    nicks: ["iirc"],
    realname: "iirc",
    servers: [{ host: "irc.test", port: 6697, tls: true }],
    username: "iirc",
  };

  it("decode as none from a Configuration written before they existed", () => {
    const decoded = Schema.decodeUnknownSync(NetworkConfiguration)(old);

    expect(decoded.highlights).toStrictEqual([]);
  });
});

describe("ignore masks", () => {
  const old = {
    channels: [],
    declined: [],
    enabled: true,
    fallbackEncoding: "windows-1252",
    login: { _tag: "None" },
    nicks: ["iirc"],
    realname: "iirc",
    servers: [{ host: "irc.test", port: 6697, tls: true }],
    username: "iirc",
  };

  it("decode as none from a Configuration written before they existed", () => {
    expect(Schema.decodeUnknownSync(NetworkConfiguration)(old).ignores).toStrictEqual([]);
  });
});

describe("answering CTCP", () => {
  const old = {
    channels: [],
    declined: [],
    enabled: true,
    fallbackEncoding: "windows-1252",
    login: { _tag: "None" },
    nicks: ["iirc"],
    realname: "iirc",
    servers: [{ host: "irc.test", port: 6697, tls: true }],
    username: "iirc",
  };

  it("decodes as off from a Configuration written before it existed, which answered nothing", () => {
    const decode = Schema.decodeUnknownSync(NetworkConfiguration);

    expect([
      decode(old).answerCtcp,
      decode({ ...old, answerCtcp: true }).answerCtcp,
      decode({ ...old, answerCtcp: false }).answerCtcp,
    ]).toStrictEqual([false, true, false]);
  });

  it("starts on for a new Network", () => {
    expect(NetworkConfiguration.fields.answerCtcp.ast.annotations).toMatchObject({ default: true });
  });
});

describe("a SASL login's mechanism", () => {
  const old = { _tag: "Sasl", account: "iirc", password: "sasl", required: true };

  it("decodes as plain from a Configuration written before it existed, which logged in with PLAIN", () => {
    const decode = Schema.decodeUnknownSync(Login);

    expect([
      decode(old),
      decode({ ...old, mechanism: "auto" }),
      decode({ ...old, mechanism: "scram-sha-256" }),
    ]).toMatchObject([
      { mechanism: "plain" },
      { mechanism: "auto" },
      { mechanism: "scram-sha-256" },
    ]);
  });

  it("starts as auto for a new Network", () => {
    expect(Login.cases.Sasl.fields.mechanism.ast.annotations).toMatchObject({ default: "auto" });
  });
});

describe("asking who is in each Channel on joining it", () => {
  const old = {
    channels: [],
    declined: [],
    enabled: true,
    fallbackEncoding: "windows-1252",
    login: { _tag: "None" },
    nicks: ["iirc"],
    realname: "iirc",
    servers: [{ host: "irc.test", port: 6697, tls: true }],
    username: "iirc",
  };

  it("decodes as off from a Configuration written before it existed, which asked nothing", () => {
    const decode = Schema.decodeUnknownSync(NetworkConfiguration);

    expect([
      decode(old).whoOnJoin,
      decode({ ...old, whoOnJoin: true }).whoOnJoin,
      decode({ ...old, whoOnJoin: false }).whoOnJoin,
    ]).toStrictEqual([false, true, false]);
  });

  it("starts on for a new Network", () => {
    expect(NetworkConfiguration.fields.whoOnJoin.ast.annotations).toMatchObject({ default: true });
  });
});

describe("a client certificate", () => {
  const old = {
    channels: [],
    declined: [],
    enabled: true,
    fallbackEncoding: "windows-1252",
    login: { _tag: "None" },
    nicks: ["iirc"],
    realname: "iirc",
    servers: [{ host: "irc.test", port: 6697, tls: true }],
    username: "iirc",
  };

  it("decodes as none from a Configuration written before it existed", () => {
    expect(Schema.decodeUnknownSync(NetworkConfiguration)(old).tls).toStrictEqual({
      _tag: "None",
    });
  });
});

describe("the Credentials a Configuration names", () => {
  it("include a client certificate's, and an External login names none of its own", () => {
    const configuration = Schema.decodeSync(NetworkConfiguration)({
      channels: [],
      declined: [],
      enabled: true,
      fallbackEncoding: "windows-1252",
      login: { _tag: "External", required: true },
      nicks: ["iirc"],
      realname: "iirc",
      servers: [{ host: "irc.test", port: 6697, tls: true }],
      tls: { _tag: "Certificate", certificate: "cert" },
      username: "iirc",
    });

    expect(credentialsOf(configuration)).toStrictEqual(new Set(["cert"]));
  });

  it("include an operator login's", () => {
    const configuration = Schema.decodeSync(NetworkConfiguration)({
      channels: [],
      declined: [],
      enabled: true,
      fallbackEncoding: "windows-1252",
      login: { _tag: "None" },
      nicks: ["iirc"],
      oper: { _tag: "Login", name: "admin", password: "operpw" },
      realname: "iirc",
      servers: [{ host: "irc.test", port: 6697, tls: true }],
      username: "iirc",
    });

    expect(credentialsOf(configuration)).toStrictEqual(new Set(["operpw"]));
  });

  it("are its password, its SASL login's, and each Channel's key, once each", () => {
    const configuration = Schema.decodeSync(NetworkConfiguration)({
      channels: [{ name: "#a" }, { key: "shared", name: "#b" }, { key: "shared", name: "#c" }],
      declined: [],
      enabled: true,
      fallbackEncoding: "windows-1252",
      login: {
        _tag: "Sasl",
        account: "iirc",
        mechanism: "auto",
        password: "sasl",
        required: false,
      },
      nicks: ["iirc"],
      password: "pass",
      realname: "iirc",
      servers: [{ host: "irc.test", port: 6697, tls: true }],
      username: "iirc",
    });

    expect(credentialsOf(configuration)).toStrictEqual(new Set(["pass", "sasl", "shared"]));
  });

  it("include a service login's", () => {
    const configuration = Schema.decodeSync(NetworkConfiguration)({
      channels: [],
      declined: [],
      enabled: true,
      fallbackEncoding: "windows-1252",
      login: {
        _tag: "Service",
        account: "iirc",
        password: "nickserv",
        service: "NickServ",
        wait: 5,
      },
      nicks: ["iirc"],
      realname: "iirc",
      servers: [{ host: "irc.test", port: 6697, tls: true }],
      username: "iirc",
    });

    expect(credentialsOf(configuration)).toStrictEqual(new Set(["nickserv"]));
  });
});

const serviceLogin = (service: string, account = "acct") => ({
  channels: [],
  declined: [],
  enabled: true,
  fallbackEncoding: "windows-1252",
  login: { _tag: "Service", account, password: "pw", service, wait: 5 },
  nicks: ["iirc"],
  realname: "iirc",
  servers: [{ host: "irc.test", port: 6697, tls: true }],
  username: "iirc",
});

describe("a service login", () => {
  it("keeps an account it was given, and takes one with none", () => {
    const { login } = serviceLogin("NickServ");
    const { account: _account, ...alone } = login;

    const decoded = [login, alone].map(
      (given) =>
        Schema.decodeUnknownSync(NetworkConfiguration)({
          ...serviceLogin("NickServ"),
          login: given,
        }).login
    );

    expect(decoded).toStrictEqual([login, alone]);
  });
});
