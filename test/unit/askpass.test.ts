/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

// Partial mock: `askpassCache` also imports from this module (secureTempDir),
// so keep the real exports and override only the socket dir. The dir has to
// exist: the server binds a socket inside it.
let mockSocketDir: string | undefined;
vi.mock("../../src/common/temp", async () => ({
  ...(await vi.importActual<typeof import("../../src/common/temp")>(
    "../../src/common/temp",
  )),
  socketDir: () => {
    if (!mockSocketDir) {
      const base = process.platform === "win32" ? os.tmpdir() : "/tmp";
      mockSocketDir = fs.mkdtempSync(path.join(base, "zygos-askpass-test-"));
    }
    return mockSocketDir;
  },
}));

import {
  AskpassServer,
  isCacheablePasswordPrompt,
  isConfirmPrompt,
} from "../../src/ssh/askpassServer";
import { buildAskpassEnv } from "../../src/ssh/askpassEnv";
import { parseOpenSshVersion, isOpenSshAtLeast } from "../../src/ssh/sshVersion";
import { spawn } from "node:child_process";
import { initCache, disposeCache } from "../../src/ssh/askpassCache";

const mockLogger = {
  info: () => {},
  debug: () => {},
  error: () => {},
  show: () => {},
  dispose: () => {},
};

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(p: string): void {
  Object.defineProperty(process, "platform", {
    value: p,
    configurable: true,
    writable: true,
  });
}

function restorePlatform(): void {
  if (realPlatform) {
    Object.defineProperty(process, "platform", realPlatform);
  }
}

afterEach(restorePlatform);

afterAll(() => {
  if (mockSocketDir) {
    fs.rmSync(mockSocketDir, { recursive: true, force: true });
    mockSocketDir = undefined;
  }
});

describe("AskpassServer", () => {
  it("responds with the password from showPrompt", async () => {
    const server = new AskpassServer(mockLogger as any, {
      showPrompt: vi.fn().mockResolvedValue("hunter2"),
    });
    const handle = await server.start();

    const response = await sendRequest(handle, "Password for host:", server.token);
    expect(response).toEqual({ password: "hunter2" });

    await server.stop();
  });

  it("rejects a request with no token", async () => {
    const showPrompt = vi.fn().mockResolvedValue("secret");
    const server = new AskpassServer(mockLogger as any, { showPrompt });
    const handle = await server.start();

    const response = await sendRaw(
      handle,
      JSON.stringify({ request: "Password:" }) + "\n",
    );
    expect(response).toEqual({ error: "unauthorized" });
    expect(showPrompt).not.toHaveBeenCalled();

    await server.stop();
  });

  it("rejects a request with a wrong token", async () => {
    const showPrompt = vi.fn().mockResolvedValue("secret");
    const server = new AskpassServer(mockLogger as any, { showPrompt });
    const handle = await server.start();

    const response = await sendRaw(
      handle,
      JSON.stringify({ request: "Password:", token: "deadbeef" }) + "\n",
    );
    expect(response).toEqual({ error: "unauthorized" });
    expect(showPrompt).not.toHaveBeenCalled();

    await server.stop();
  });

  it("responds with cancelled when showPrompt returns undefined", async () => {
    const server = new AskpassServer(mockLogger as any, {
      showPrompt: vi.fn().mockResolvedValue(undefined),
    });
    const handle = await server.start();

    const response = await sendRequest(handle, "Passphrase:", server.token);
    expect(response).toEqual({ cancelled: true });

    await server.stop();
  });

  it("handles multiple sequential requests", async () => {
    let call = 0;
    const passwords = ["pw1", "pw2"];
    const server = new AskpassServer(mockLogger as any, {
      showPrompt: vi.fn().mockImplementation(() =>
        Promise.resolve(passwords[call++]),
      ),
    });
    const handle = await server.start();

    expect(await sendRequest(handle, "Prompt 1", server.token)).toEqual({
      password: "pw1",
    });
    expect(await sendRequest(handle, "Prompt 2", server.token)).toEqual({
      password: "pw2",
    });

    await server.stop();
  });

  it("retries up to 3 times for wrong key passphrases", async () => {
    const showPrompt = vi.fn().mockResolvedValue("wrong");
    const server = new AskpassServer(mockLogger as any, { showPrompt });
    const handle = await server.start();

    const response = await sendRequest(
      handle,
      "Enter passphrase for key '/nonexistent/key':",
      server.token,
    );

    // Key file doesn't exist -> validatePassphrase returns invalid each time.
    // Server should retry 3 times, then return the error.
    expect(showPrompt).toHaveBeenCalledTimes(3);
    expect(response).toHaveProperty("error");
    expect(response.error).toContain("not found");

    await server.stop();
  });

  it("passes errorMessage to showPrompt on retry", async () => {
    const calls: (string | undefined)[] = [];
    const showPrompt = vi.fn().mockImplementation((_prompt: string, errorMessage?: string) => {
      calls.push(errorMessage);
      return Promise.resolve("wrong");
    });
    const server = new AskpassServer(mockLogger as any, { showPrompt });
    const handle = await server.start();

    await sendRequest(
      handle,
      "Enter passphrase for key '/nonexistent/key':",
      server.token,
    );

    // First call has no errorMessage, subsequent calls do.
    expect(calls).toHaveLength(3);
    expect(calls[0]).toBeUndefined();
    expect(calls[1]).toContain("not found");
    expect(calls[2]).toContain("not found");

    await server.stop();
  });

  it("returns cancelled when user dismisses the prompt", async () => {
    const server = new AskpassServer(mockLogger as any, {
      showPrompt: vi.fn().mockResolvedValue(undefined),
    });
    const handle = await server.start();

    const response = await sendRequest(
      handle,
      "Enter passphrase for key '/nonexistent/key':",
      server.token,
    );

    // User cancelled on first attempt - no retry.
    expect(response).toEqual({ cancelled: true });

    await server.stop();
  });
});

describe("AskpassServer.generateSocketPath", () => {
  // generateSocketPath is private; call it via the server instance without
  // starting a listener so the path-format branches can be exercised on
  // any host OS without a real socket/pipe.
  it("returns a Windows named-pipe path on win32", () => {
    setPlatform("win32");
    const server = new AskpassServer(mockLogger as any, {
      showPrompt: vi.fn(),
    });
    const p = (server as unknown as { generateSocketPath(): string }).generateSocketPath();
    expect(p.startsWith("\\\\.\\pipe\\aergic-askpass-")).toBe(true);
    // 32 hex chars after the prefix.
    expect(p.slice("\\\\.\\pipe\\aergic-askpass-".length)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("returns a Unix socket path under socketDir() on linux", () => {
    setPlatform("linux");
    const server = new AskpassServer(mockLogger as any, {
      showPrompt: vi.fn(),
    });
    const p = (server as unknown as { generateSocketPath(): string }).generateSocketPath();
    // `path.join` uses the host's separators, so match either.
    expect(p).toMatch(/zygos-askpass-test-[^\\/]+[\\/]aergic-askpass-[0-9a-f]{32}\.sock$/);
  });

  it("returns a Unix socket path under socketDir() on darwin", () => {
    // `socketDir()` is mocked: the real one touches the filesystem and
    // validates ownership, which only makes sense on the host platform.
    setPlatform("darwin");
    const server = new AskpassServer(mockLogger as any, {
      showPrompt: vi.fn(),
    });
    const p = (server as unknown as { generateSocketPath(): string }).generateSocketPath();
    expect(p).toMatch(/zygos-askpass-test-[^\\/]+[\\/]aergic-askpass-[0-9a-f]{32}\.sock$/);
  });
});

function sendRequest(
  handle: string,
  prompt: string,
  token: string,
): Promise<{ password?: string; cancelled?: boolean; error?: string }> {
  return sendRaw(handle, JSON.stringify({ request: prompt, token }) + "\n");
}

describe("AskpassServer host password cache scoping", () => {
  let cacheDir: string;

  beforeAll(async () => {
    cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "zygos-askpass-scope-"));
    const store = new Map<string, string>();
    const secrets = {
      get: (k: string) => Promise.resolve(store.get(k)),
      store: (k: string, v: string) => {
        store.set(k, v);
        return Promise.resolve();
      },
      delete: (k: string) => {
        store.delete(k);
        return Promise.resolve();
      },
    };
    await initCache(
      secrets as any,
      path.join(cacheDir, "askpass.db"),
      mockLogger as any,
      "test.askpass.scope",
    );
  });

  afterAll(async () => {
    await disposeCache();
    try {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  it("does not reuse a host password cached for another destination", async () => {
    const showA = vi.fn().mockResolvedValue("pw-a");
    const serverA = new AskpassServer(mockLogger as any, {
      scope: "alice@host-a:22",
      showPrompt: showA,
    });
    const handleA = await serverA.start();
    expect(await sendRequest(handleA, "Password:", serverA.token)).toEqual({
      password: "pw-a",
    });
    await serverA.stop();

    const showB = vi.fn().mockResolvedValue("pw-b");
    const serverB = new AskpassServer(mockLogger as any, {
      scope: "alice@host-b:22",
      showPrompt: showB,
    });
    const handleB = await serverB.start();
    expect(await sendRequest(handleB, "Password:", serverB.token)).toEqual({
      password: "pw-b",
    });
    expect(showB).toHaveBeenCalledTimes(1);
    await serverB.stop();

    // Same destination and prompt is a cache hit: no second prompt.
    const showA2 = vi.fn().mockResolvedValue("ignored");
    const serverA2 = new AskpassServer(mockLogger as any, {
      scope: "alice@host-a:22",
      showPrompt: showA2,
    });
    const handleA2 = await serverA2.start();
    expect(await sendRequest(handleA2, "Password:", serverA2.token)).toEqual({
      password: "pw-a",
    });
    expect(showA2).not.toHaveBeenCalled();
    await serverA2.stop();
  });

  it("handles only the first newline-delimited request per connection", async () => {
    const show = vi.fn().mockResolvedValue("secret");
    const server = new AskpassServer(mockLogger as any, {
      scope: "dup@host:22",
      showPrompt: show,
    });
    const handle = await server.start();
    try {
      const response = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(handle, () => {
          const line = JSON.stringify({ request: "DupPrompt:", token: server.token });
          sock.write(line + "\n");
          sock.write(line + "\n");
        });
        let out = "";
        sock.on("data", (d) => { out += d.toString("utf-8"); });
        sock.on("end", () => resolve(out));
        sock.on("error", reject);
      });
      expect(JSON.parse(response.trim())).toEqual({ password: "secret" });
      expect(show).toHaveBeenCalledTimes(1);
    } finally {
      await server.stop();
    }
  });

  it("caches standard password and PAM password prompts, but never OTP/2FA prompts (L3)", async () => {
    expect(isCacheablePasswordPrompt("alice@example.com's password:")).toBe(true);
    expect(isCacheablePasswordPrompt("(alice@example.com) Password: ")).toBe(true);
    expect(isCacheablePasswordPrompt("Password:")).toBe(true);
    expect(isCacheablePasswordPrompt("(alice@example.com) Verification code: ")).toBe(false);
    expect(isCacheablePasswordPrompt("Enter PIN for authenticator:")).toBe(false);
    expect(isCacheablePasswordPrompt("Duo two-factor login:")).toBe(false);

    const show = vi.fn().mockResolvedValueOnce("111111").mockResolvedValueOnce("222222");
    const server = new AskpassServer(mockLogger as any, {
      scope: "otp@host:22",
      showPrompt: show,
    });
    const handle = await server.start();
    try {
      const r1 = await sendRequest(handle, "(otp@host) Verification code: ", server.token);
      const r2 = await sendRequest(handle, "(otp@host) Verification code: ", server.token);
      expect(r1).toEqual({ password: "111111" });
      expect(r2).toEqual({ password: "222222" });
      expect(show).toHaveBeenCalledTimes(2);
    } finally {
      await server.stop();
    }
  });

  it("routes host-key confirmation prompts to showConfirm and never caches them (L3)", async () => {
    expect(isConfirmPrompt("Are you sure you want to continue connecting (yes/no/[fingerprint])?")).toBe(true);
    expect(isConfirmPrompt("anything", "confirm")).toBe(true);

    const showPrompt = vi.fn();
    const showConfirm = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const server = new AskpassServer(mockLogger as any, {
      scope: "confirm@host:22",
      showPrompt,
      showConfirm,
    });
    const handle = await server.start();
    try {
      const r1 = await sendRaw(
        handle,
        JSON.stringify({
          request: "The authenticity of host 'example.com' can't be established.",
          token: server.token,
          promptType: "confirm",
        }) + "\n",
      );
      const r2 = await sendRaw(
        handle,
        JSON.stringify({
          request: "The authenticity of host 'example.com' can't be established.",
          token: server.token,
          promptType: "confirm",
        }) + "\n",
      );
      expect(r1).toEqual({ confirmed: true });
      expect(r2).toEqual({ confirmed: false });
      expect(showConfirm).toHaveBeenCalledTimes(2);
      expect(showPrompt).not.toHaveBeenCalled();
    } finally {
      await server.stop();
    }
  });

  it("does not cache or replay passphrases when allowPassphraseCache is false (L1)", async () => {
    expect(parseOpenSshVersion("OpenSSH_8.4p1, OpenSSL 1.1.1")).toEqual({ major: 8, minor: 4 });
    expect(parseOpenSshVersion("OpenSSH_for_Windows_8.1p1, LibreSSL 3.0.2")).toEqual({ major: 8, minor: 1 });
    expect(isOpenSshAtLeast({ major: 8, minor: 4 }, 8, 5)).toBe(false);
    expect(isOpenSshAtLeast({ major: 8, minor: 5 }, 8, 5)).toBe(true);
    expect(isOpenSshAtLeast({ major: 9, minor: 0 }, 8, 5)).toBe(true);

    const show = vi.fn().mockResolvedValueOnce("pp1").mockResolvedValueOnce("pp2");
    const server = new AskpassServer(mockLogger as any, {
      scope: "old@host:22",
      allowPassphraseCache: false,
      showPrompt: show,
    });
    const handle = await server.start();
    try {
      const prompt = "Enter passphrase for key '/home/u/.ssh/id_ed25519':";
      const r1 = await sendRequest(handle, prompt, server.token);
      const r2 = await sendRequest(handle, prompt, server.token);
      expect(r1).toEqual({ password: "pp1" });
      expect(r2).toEqual({ password: "pp2" });
      expect(show).toHaveBeenCalledTimes(2);
    } finally {
      await server.stop();
    }
  });

  it("uses Node preload on Windows instead of askpass.cmd and passes malicious prompt safely (H1)", async () => {
    const preloadPath = path.resolve(__dirname, "../../scripts/askpass/askpass-preload.mjs");
    const mainPath = path.resolve(__dirname, "../../scripts/askpass/askpass-main.js");
    const seenPrompts: string[] = [];
    const server = new AskpassServer(mockLogger as any, {
      scope: "win@host:22",
      showPrompt: async (p) => {
        seenPrompts.push(p);
        return "win-secret";
      },
    });
    const handle = await server.start();
    try {
      const launch = buildAskpassEnv({
        handle,
        token: server.token,
        nodePath: process.execPath,
        askpassScript: preloadPath,
        askpassMain: mainPath,
        platform: "win32",
      });
      expect(launch.env.SSH_ASKPASS).toBe(process.execPath);
      expect(launch.env.SSH_ASKPASS).not.toContain(".cmd");
      expect(launch.env.NODE_OPTIONS).toContain("--import=file://");

      const maliciousPrompt = '(user@host) x" & echo INJECTED & rem "';
      const child = await new Promise<{ status: number | null; stdout: string }>((resolve, reject) => {
        const proc = spawn(launch.env.SSH_ASKPASS, [maliciousPrompt], {
          env: { ...process.env, ...launch.env },
        });
        let stdout = "";
        proc.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
        proc.on("error", reject);
        proc.on("close", (status) => resolve({ status, stdout }));
      });
      expect(child.status).toBe(0);
      expect(child.stdout).toBe("win-secret");
      expect(child.stdout).not.toContain("INJECTED");
      expect(seenPrompts).toEqual([maliciousPrompt]);
    } finally {
      await server.stop();
    }
  });
});

function sendRaw(
  handle: string,
  raw: string,
): Promise<{ password?: string; cancelled?: boolean; error?: string }> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(handle);
    let buf = "";
    client.on("connect", () => {
      client.write(raw);
    });
    client.on("data", (data) => {
      buf += data.toString();
      if (buf.endsWith("\n")) {
        client.end();
        resolve(JSON.parse(buf.trim()));
      }
    });
    client.on("error", reject);
    setTimeout(() => {
      client.destroy();
      reject(new Error("timeout"));
    }, 2000);
  });
}
