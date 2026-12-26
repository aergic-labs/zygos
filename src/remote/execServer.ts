/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * ExecServer backed by SSH exec + SOCKS5.
 *
 * `resolveExecServer` returns one. The child resolver (artizo) drives
 * Docker, file writes, and container connections through it.
 */

import type { ChildProcess } from "node:child_process";
import type { Logger } from "../common/logger";
import type { ISshConnection, ExecResult } from "../ssh/connection";
import { shellQuote } from "../remote/busybox";
import { socks5Connect } from "../net/socks5";
import { wrapSocket } from "../net/managedConnection";
import { TransportClient } from "../transport/client";

// --- Types matching vscode.proposed.resolvers.d.ts ---

interface ProcessExit {
  readonly status: number;
  readonly message?: string;
}

export interface ReadStream {
  readonly onDidReceiveMessage: (listener: (e: Uint8Array) => void) => {
    dispose(): void;
  };
  readonly onEnd: Promise<void>;
}

export interface WriteStream {
  write(data: Uint8Array): void;
  end(): void;
}

export interface SpawnedCommand {
  readonly stdin: WriteStream;
  readonly stdout: ReadStream;
  readonly stderr: ReadStream;
  readonly onExit: Promise<ProcessExit>;
}

export interface ExecEnvironment {
  readonly env: Record<string, string>;
  readonly osPlatform: string;
  readonly osRelease?: string;
}

export interface FileStat {
  readonly type: number;
  readonly ctime: number;
  readonly mtime: number;
  readonly size: number;
}

export interface DirectoryEntry {
  readonly type: number;
  readonly name: string;
}

// FileType bitmask values (from vscode namespace).
const FT_UNKNOWN = 0;
const FT_FILE = 1;
const FT_DIR = 2;
const FT_SYMLINK = 64;

/**
 * ReadStream that buffers chunks until the first listener attaches.
 *
 * The sources here (transport sockets, child stdio, managed message passing)
 * can deliver data before the consumer has had a chance to subscribe -- e.g.
 * `ExecServer.fs.read` opens a GET, and the file body can arrive in the same
 * segment as the response header, i.e. before `read()` even returns. A plain
 * event drops those chunks. Buffer instead, and replay on subscribe.
 */
export class BufferedReadStream implements ReadStream {
  readonly onEnd: Promise<void>;
  private readonly listeners = new Set<(e: Uint8Array) => void>();
  private pending: Uint8Array[] = [];

  constructor(onEnd: Promise<void>) {
    this.onEnd = onEnd;
  }

  /** Called by the source. Copies, because callers may reuse buffers. */
  protected push(data: Uint8Array): void {
    const chunk = new Uint8Array(
      data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    );
    if (this.listeners.size === 0) {
      this.pending.push(chunk);
      return;
    }
    for (const listener of this.listeners) listener(chunk);
  }

  get onDidReceiveMessage() {
    return (listener: (e: Uint8Array) => void) => {
      this.listeners.add(listener);
      if (this.pending.length > 0) {
        const queued = this.pending;
        this.pending = [];
        for (const chunk of queued) listener(chunk);
      }
      return {
        dispose: () => {
          this.listeners.delete(listener);
        },
      };
    };
  }
}

// --- Stream wrappers ---

/** Wraps a ChildProcess stdout/stderr as a ReadStream. */
class ProcReadStream extends BufferedReadStream {
  constructor(
    child: ChildProcess,
    stream: NodeJS.ReadableStream | null | undefined,
  ) {
    super(
      new Promise<void>((resolve) => {
        child.on("close", () => resolve());
        child.on("error", () => resolve());
      }),
    );
    stream?.on("data", (chunk: Buffer) => this.push(chunk));
  }
}

/** Wraps a ChildProcess stdin as a WriteStream. */
class ProcWriteStream implements WriteStream {
  constructor(
    private readonly stdin: NodeJS.WritableStream | null | undefined,
  ) {}
  write(data: Uint8Array): void {
    this.stdin?.write(
      Buffer.from(data.buffer, data.byteOffset, data.byteLength),
    );
  }
  end(): void {
    this.stdin?.end();
  }
}

/** Wraps a transport stream as a ReadStream. `onEnd` resolves on process
 *  exit, since the transport has no per-stream end signal. */
class TransportReadStream extends BufferedReadStream {
  constructor(
    src: { onData(cb: (d: Buffer) => void): void },
    onExit: Promise<unknown>,
  ) {
    super(onExit.then(() => undefined));
    src.onData((d) => this.push(d));
  }
}

/**
 * Buffers writes, flushes via conn.putFile on end(). For the session
 * path, where spawnProcess + stdin isn't available (control shell stdin
 * is shared). `done` resolves when putFile completes.
 */
class BufferingWriteStream implements WriteStream {
  private readonly chunks: Buffer[] = [];
  readonly done: Promise<void>;
  private resolveDone!: () => void;
  private rejectDone!: (err: Error) => void;

  constructor(
    private readonly flush: (content: Buffer) => Promise<ExecResult>,
  ) {
    this.done = new Promise<void>((resolve, reject) => {
      this.resolveDone = resolve;
      this.rejectDone = reject;
    });
  }

  write(data: Uint8Array): void {
    this.chunks.push(Buffer.from(data));
  }

  end(): void {
    this.flush(Buffer.concat(this.chunks))
      .then((result) => {
        if (result.exitCode === 0 || result.exitCode === null) {
          this.resolveDone();
        } else {
          this.rejectDone(new Error(`write failed with code ${result.exitCode}`));
        }
      })
      .catch((err) => {
        this.rejectDone(
          new Error(`write failed: ${err instanceof Error ? err.message : String(err)}`),
        );
      });
  }
}

/** Adapts a ManagedMessagePassing to ReadStream & WriteStream. */
class TcpStream extends BufferedReadStream implements WriteStream {
  constructor(passing: any) {
    super(
      new Promise<void>((resolve) => {
        passing.onDidClose(() => resolve());
      }),
    );
    passing.onDidReceiveMessage((data: Uint8Array) => {
      this.push(data);
    });
    // Wire write/end to the underlying passing.
    this._write = (data: Uint8Array) => passing.send(data);
    this._end = () => passing.end();
  }

  private _write: (data: Uint8Array) => void;
  private _end: () => void;

  write(data: Uint8Array): void {
    this._write(data);
  }
  end(): void {
    this._end();
  }
}

// --- ExecServer ---

export class SshExecServer {
  private readonly getTransportClient: () => TransportClient | undefined;

  constructor(
    private readonly conn: ISshConnection,
    private readonly socksPort: number | undefined,
    private readonly logger: Logger,
    transportClient?: TransportClient | (() => TransportClient | undefined),
  ) {
    this.getTransportClient =
      typeof transportClient === "function"
        ? transportClient
        : () => transportClient;
  }

  private get transportClient(): TransportClient | undefined {
    return this.getTransportClient();
  }

  /** Spawn a command, returning streaming stdin/stdout/stderr.
   *
   *  With the transport: real streams over the Go bridge.
   *
   *  Without it: spawn directly over SSH. Session path stdin is a no-op
   *  (control shell stdin is shared). */
  spawn(
    command: string,
    args: string[],
    options?: { env?: Record<string, string>; cwd?: string },
  ): Promise<SpawnedCommand> {
    const fullCmd = this.buildCommand(command, args, options);
    const logCmd = options?.env
      ? this.buildCommand(command, args, options, true)
      : fullCmd;
    this.logger.info(`[execServer] spawn: ${logCmd}`);

    if (this.transportClient) {
      // Pass options.env via the transport's process env map instead of
      // interpolating secrets into `sh -c` argv.
      const cmdWithoutEnv = options?.env
        ? this.buildCommand(command, args, { cwd: options.cwd })
        : fullCmd;
      return this.spawnViaTransport(cmdWithoutEnv, this.transportClient, options?.env);
    }

    const child = this.conn.spawnProcess(fullCmd);

    const stdout = new ProcReadStream(child, child.stdout);
    const stderr = new ProcReadStream(child, child.stderr);
    const stdin = new ProcWriteStream(child.stdin);

    const onExit = new Promise<ProcessExit>((resolve) => {
      child.on("close", (code, signal) => {
        const status = code ?? (signal ? 1 : 0);
        const msg = signal ? `killed by signal ${signal}` : undefined;
        if (status !== 0) {
          this.logger.info(`[execServer] spawn exited: ${status}${msg ? ` (${msg})` : ""}`);
        } else {
          this.logger.debug(`[execServer] spawn exited: 0`);
        }
        resolve({ status, message: msg });
      });
      child.on("error", (err) => {
        this.logger.info(`[execServer] spawn error: ${err.message}`);
        resolve({ status: 1, message: err.message });
      });
    });

    return Promise.resolve({ stdin, stdout, stderr, onExit });
  }

  /** Spawn via the Go transport; see {@link spawn}. */
  private async spawnViaTransport(
    fullCmd: string,
    client: TransportClient,
    env?: Record<string, string>,
  ): Promise<SpawnedCommand> {
    const proc = await client.spawn("sh", ["-c", fullCmd], env ? { env } : undefined);
    const onExit = proc.onExit.then((e) => ({ status: e.status }));
    // Swallow rejection on the stream end promises so only onExit surfaces it.
    const streamEnd = onExit.then(() => undefined, () => undefined);
    return {
      stdin: proc.stdin,
      stdout: new TransportReadStream(proc.stdout, streamEnd),
      stderr: new TransportReadStream(proc.stderr, streamEnd),
      onExit,
    };
  }

  /** Get the remote environment + OS info. */
  async env(): Promise<ExecEnvironment> {
    if (this.transportClient) {
      return this.transportClient.env();
    }
    const platResult = await this.conn.exec("uname -s");
    const platOut = platResult.stdout.trim();
    let osPlatform: string;
    switch (platOut) {
      case "Linux":
        osPlatform = "linux";
        break;
      case "Darwin":
        osPlatform = "darwin";
        break;
      default:
        osPlatform = platOut.toLowerCase();
        break;
    }

    const relResult = await this.conn.exec("uname -r");
    const osRelease = relResult.stdout.trim() || undefined;

    const envResult = await this.conn.exec("env");
    const env: Record<string, string> = {};
    for (const line of envResult.stdout.split("\n")) {
      const eq = line.indexOf("=");
      if (eq > 0) {
        env[line.substring(0, eq)] = line.substring(eq + 1);
      }
    }

    this.logger.info(
      `[execServer] env: platform=${osPlatform} release=${osRelease ?? "?"} vars=${Object.keys(env).length}`,
    );
    return { env, osPlatform, osRelease };
  }

  /** Kill a process on the remote by PID. */
  async kill(processId: number): Promise<void> {
    if (!Number.isInteger(processId) || processId <= 0) {
      throw new Error(`Invalid processId: ${processId}`);
    }
    this.logger.info(`[execServer] kill pid=${processId}`);
    if (this.transportClient) {
      return this.transportClient.kill(processId);
    }
    await this.conn.exec(`kill ${processId}`);
  }

  /** Connect to a TCP host:port on the remote via SOCKS5. */
  async tcpConnect(
    host: string,
    port: number,
  ): Promise<{ stream: any; done: Promise<void> }> {
    if (!this.socksPort) {
      throw new Error("SOCKS port not available");
    }
    this.logger.info(
      `[execServer] tcpConnect ${host}:${port} via SOCKS :${this.socksPort}`,
    );
    try {
      const socket = await socks5Connect("127.0.0.1", this.socksPort, host, port);
      const passing = wrapSocket(socket);
      const stream = new TcpStream(passing);
      const done = new Promise<void>((resolve, reject) => {
        passing.onDidClose((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      this.logger.info(`[execServer] tcpConnect ${host}:${port} connected`);
      return { stream, done };
    } catch (err) {
      this.logger.info(
        `[execServer] tcpConnect ${host}:${port} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    }
  }


  /** File system operations backed by SSH exec. */
  readonly fs = {
    stat: async (path: string): Promise<FileStat> => {
      this.logger.debug(`[execServer] fs.stat: ${path}`);
      if (this.transportClient) {
        return this.transportClient.stat(path);
      }
      const result = await this.conn.exec(
        `sh -c ${shellQuote('stat -c "%F %s %Y" "$1" 2>/dev/null || stat -f "%HT %z %m" "$1" 2>/dev/null')} sh ${shellQuote(path)}`,
      );
      if (result.exitCode !== 0) {
        this.logger.info(`[execServer] fs.stat failed: ${path}: ${result.stderr.trim()}`);
        throw new Error(`stat failed for ${path}: ${result.stderr}`);
      }
      // Output format: "<type> <size> <mtime>"
      // Type can be multi-word: "regular file", "directory",
      // "symbolic link", etc. Size and mtime are always integers.
      const trimmed = result.stdout.trim();
      // Split from the right: size and mtime are the last two tokens.
      const mtimeMatch = trimmed.match(/(\d+)\s*$/);
      const sizeMatch = trimmed.match(/(\d+)\s+\d+\s*$/);
      const typeStr = trimmed.replace(/\s*\d+\s+\d+\s*$/, "").trim();
      const size = sizeMatch ? parseInt(sizeMatch[1], 10) : 0;
      const mtime = mtimeMatch ? parseInt(mtimeMatch[1], 10) : 0;

      let type = FT_UNKNOWN;
      if (
        typeStr.startsWith("regular") ||
        typeStr === "File"
      ) {
        type = FT_FILE;
      } else if (typeStr.startsWith("directory") || typeStr === "Directory") {
        type = FT_DIR;
      } else if (
        typeStr.includes("symbolic link") ||
        typeStr.includes("link")
      ) {
        type = FT_SYMLINK;
      }

      return { type, ctime: mtime, mtime, size };
    },

    mkdirp: async (path: string): Promise<void> => {
      this.logger.debug(`[execServer] fs.mkdirp: ${path}`);
      if (this.transportClient) {
        return this.transportClient.mkdir(path);
      }
      const result = await this.conn.exec(`mkdir -p ${shellQuote(path)}`);
      if (result.exitCode !== 0) {
        this.logger.info(`[execServer] fs.mkdirp failed: ${path}: ${result.stderr.trim()}`);
        throw new Error(`mkdirp failed for ${path}: ${result.stderr}`);
      }
    },

    rm: async (path: string): Promise<void> => {
      this.logger.debug(`[execServer] fs.rm: ${path}`);
      if (this.transportClient) {
        return this.transportClient.rm(path);
      }
      await this.conn.exec(`rm -rf ${shellQuote(path)}`);
    },

    rename: async (fromPath: string, toPath: string): Promise<void> => {
      this.logger.debug(`[execServer] fs.rename: ${fromPath} -> ${toPath}`);
      if (this.transportClient) {
        return this.transportClient.rename(fromPath, toPath);
      }
      const result = await this.conn.exec(
        `mv ${shellQuote(fromPath)} ${shellQuote(toPath)}`,
      );
      if (result.exitCode !== 0) {
        this.logger.info(`[execServer] fs.rename failed: ${fromPath} -> ${toPath}: ${result.stderr.trim()}`);
        throw new Error(
          `rename failed ${fromPath} -> ${toPath}: ${result.stderr}`,
        );
      }
    },

    readdir: async (path: string): Promise<DirectoryEntry[]> => {
      this.logger.debug(`[execServer] fs.readdir: ${path}`);
      if (this.transportClient) {
        return this.transportClient.readdir(path);
      }
      const result = await this.conn.exec(`ls -A -F ${shellQuote(path)}`);
      if (result.exitCode !== 0) {
        this.logger.info(`[execServer] fs.readdir failed: ${path}: ${result.stderr.trim()}`);
        throw new Error(`readdir failed for ${path}: ${result.stderr}`);
      }
      const entries: DirectoryEntry[] = [];
      for (const line of result.stdout.split("\n")) {
        if (!line) continue;
        let type: number;
        let name = line;
        const last = line[line.length - 1];
        if (last === "/") {
          type = FT_DIR;
          name = line.slice(0, -1);
        } else if (last === "@") {
          type = FT_SYMLINK;
          name = line.slice(0, -1);
        } else if (last === "*" || last === "=" || last === "|") {
          type = last === "|" ? FT_UNKNOWN : FT_FILE;
          name = line.slice(0, -1);
        } else {
          type = FT_FILE;
        }
        entries.push({ type, name });
      }
      return entries;
    },

    read: async (path: string): Promise<ReadStream> => {
      this.logger.debug(`[execServer] fs.read: ${path}`);
      if (this.transportClient) {
        const src = await this.transportClient.openGetFile(path);
        return new TransportReadStream(src, src.onEnd);
      }
      const child = this.conn.spawnProcess(`cat ${shellQuote(path)}`);
      return new ProcReadStream(child, child.stdout);
    },

    write: async (
      path: string,
    ): Promise<{ stream: WriteStream; done: Promise<void> }> => {
      this.logger.debug(`[execServer] fs.write: ${path}`);
      if (this.transportClient) {
        const { writer, done } = await this.transportClient.openPutFile(path);
        return { stream: writer, done };
      }
      // Session path: buffer chunks and flush via putFile (control shell
      // stdin is shared, so spawnProcess + cat can't stream per-file stdin).
      if (this.conn.putFile) {
        const flush = (content: Buffer) => this.conn.putFile(path, content);
        const stream = new BufferingWriteStream(flush);
        return Promise.resolve({ stream, done: stream.done });
      }
      const child = this.conn.spawnProcess(`cat > ${shellQuote(path)}`);
      const stream = new ProcWriteStream(child.stdin);
      const done = new Promise<void>((resolve, reject) => {
        child.on("close", (code) => {
          if (code === 0 || code === null) resolve();
          else reject(new Error(`write failed with code ${code}`));
        });
        child.on("error", (err) =>
          reject(new Error(`write failed: ${err.message}`)),
        );
      });
      return Promise.resolve({ stream, done });
    },
  };

  // --- Helpers ---

  private buildCommand(
    command: string,
    args: string[],
    options?: { env?: Record<string, string>; cwd?: string },
    redactEnv = false,
  ): string {
    const parts: string[] = [];
    if (options?.env) {
      // Use `env` to set vars instead of POSIX `K=V command` prefix syntax,
      // which non-POSIX shells (e.g. fish) don't understand.
      parts.push("env");
      for (const [k, v] of Object.entries(options.env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
          throw new Error(`Invalid env var name: ${k}`);
        }
        parts.push(redactEnv ? `${k}=<redacted>` : `${k}=${shellQuote(v)}`);
      }
    }
    if (options?.cwd) {
      // Use `sh -c 'cd "$0" && exec "$@"'` with cwd as $0 and command+args
      // as $@, so the script stays single-quote-free (no nested quoting)
      // and works regardless of the remote login shell.
      parts.push(
        `sh -c ${shellQuote('cd "$0" && exec "$@"')} ${shellQuote(options.cwd)}`,
      );
    }
    parts.push(shellQuote(command));
    for (const a of args) {
      parts.push(shellQuote(a));
    }
    return parts.join(" ");
  }
}
