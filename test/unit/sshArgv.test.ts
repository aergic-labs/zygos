/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, it, expect } from "vitest";
import {
  sessionSshArgs,
  sshTerminalArgs,
  socksForwardArgs,
} from "../../src/ssh/argv";

describe("sessionSshArgs", () => {
  it("puts -- before the destination", () => {
    expect(sessionSshArgs(["-T", "-D", "1080"], "dev@host")).toEqual([
      "-T",
      "-D",
      "1080",
      "--",
      "dev@host",
      "sh",
    ]);
  });

  it("keeps an option-shaped destination after --", () => {
    expect(sessionSshArgs(["-T"], "-oProxyCommand=x")).toEqual([
      "-T",
      "--",
      "-oProxyCommand=x",
      "sh",
    ]);
  });
});

describe("sshTerminalArgs", () => {
  it("puts -- before the alias", () => {
    expect(
      sshTerminalArgs("prod", { configFile: "/tmp/ssh_config", tcpTimeoutSeconds: 15 }),
    ).toEqual(["-o", "ConnectTimeout=15", "-F", "/tmp/ssh_config", "--", "prod"]);
  });

  it("omits optional flags when unset", () => {
    expect(sshTerminalArgs("prod", {})).toEqual(["--", "prod"]);
  });

  it("rejects an option-shaped alias", () => {
    expect(() => sshTerminalArgs("-oProxyCommand=x", {})).toThrow();
  });
});

describe("socksForwardArgs", () => {
  it("binds loopback only and fails the connect on a bind clash", () => {
    expect(socksForwardArgs(41257)).toEqual([
      "-o",
      "ExitOnForwardFailure=yes",
      "-D",
      "127.0.0.1:41257",
    ]);
  });
});
