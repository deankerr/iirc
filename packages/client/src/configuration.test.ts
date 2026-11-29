import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  configurationFields,
  credentialsOf,
  Login,
  NetworkConfiguration,
} from "./configuration.ts";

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
    expect(configurationFields.answerCtcp.ast.annotations).toMatchObject({ default: true });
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
    expect(configurationFields.whoOnJoin.ast.annotations).toMatchObject({ default: true });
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

  it("include the one told to a service", () => {
    const configuration = Schema.decodeSync(NetworkConfiguration)({
      channels: [],
      declined: [],
      enabled: true,
      fallbackEncoding: "windows-1252",
      identify: {
        _tag: "Service",
        account: "iirc",
        password: "nickserv",
        service: "NickServ",
        wait: 5,
      },
      login: { _tag: "None" },
      nicks: ["iirc"],
      realname: "iirc",
      servers: [{ host: "irc.test", port: 6697, tls: true }],
      username: "iirc",
    });

    expect(credentialsOf(configuration)).toStrictEqual(new Set(["nickserv"]));
  });
});

const base = {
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

const told = (service: string, account = "acct") => ({
  _tag: "Service",
  account,
  password: "pw",
  service,
  wait: 5,
});

describe("telling a service", () => {
  it("keeps an account it was given, and takes one with none", () => {
    const given = told("NickServ");
    const { account: _account, ...alone } = given;

    const decoded = [given, alone].map(
      (identify) => Schema.decodeUnknownSync(NetworkConfiguration)({ ...base, identify }).identify
    );

    expect(decoded).toStrictEqual([given, alone]);
  });

  it("is kept beside a SASL login", () => {
    const login = {
      _tag: "Sasl",
      account: "iirc",
      mechanism: "auto",
      password: "sasl",
      required: false,
    };

    const decoded = Schema.decodeUnknownSync(NetworkConfiguration)({
      ...base,
      identify: told("NickServ"),
      login,
    });

    expect([decoded.login, decoded.identify]).toStrictEqual([login, told("NickServ")]);
  });

  it("decodes as none from a Configuration written before it existed", () => {
    expect(Schema.decodeUnknownSync(NetworkConfiguration)(base).identify).toStrictEqual({
      _tag: "None",
    });
  });

  it("decodes from a Configuration that held it as its login, with no login, and is written back as identify", () => {
    const decoded = Schema.decodeUnknownSync(NetworkConfiguration)({
      ...base,
      login: told("NickServ"),
    });

    expect([
      decoded.login,
      decoded.identify,
      Schema.encodeSync(NetworkConfiguration)(decoded),
    ]).toMatchObject([
      { _tag: "None" },
      told("NickServ"),
      { identify: told("NickServ"), login: { _tag: "None" } },
    ]);
  });

  it("keeps the identify a Configuration names, even none, over a service login it also holds", () => {
    const decoded = [told("NewServ"), { _tag: "None" }].map((identify) =>
      Schema.decodeUnknownSync(NetworkConfiguration)({ ...base, identify, login: told("NickServ") })
    );

    expect(decoded.map(({ identify, login }) => [login, identify])).toStrictEqual([
      [{ _tag: "None" }, told("NewServ")],
      [{ _tag: "None" }, { _tag: "None" }],
    ]);
  });
});
