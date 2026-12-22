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

import { AskpassServer } from "../../src/ssh/askpassServer";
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
