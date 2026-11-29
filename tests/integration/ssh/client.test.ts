import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { utils } from "ssh2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LogSink } from "@/lib/ssh/types";
import { connectServer, probeServer } from "@/lib/ssh/connection";

import {
  startMockSshServer,
  type MockCommandHandler,
  type MockSshServer,
  type MockSshServerOptions,
} from "../../helpers/ssh-server";

const servers: MockSshServer[] = [];
let keysDir: string;

beforeEach(() => {
  keysDir = mkdtempSync(path.join(tmpdir(), "updater-ssh-"));
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  rmSync(keysDir, { recursive: true, force: true });
});

async function startServer(
  handler: MockCommandHandler,
  options: Omit<MockSshServerOptions, "handler"> = {},
): Promise<MockSshServer> {
  const server = await startMockSshServer({ handler, ...options });
  servers.push(server);
  writeKey("id_ed25519", server.clientKey);
  return server;
}

function writeKey(name: string, content: string, mode = 0o600): string {
  const file = path.join(keysDir, name);
  writeFileSync(file, content, { mode });
  chmodSync(file, mode);
  return file;
}

function input(server: MockSshServer, keyFile = "id_ed25519") {
  return {
    host: "127.0.0.1",
    port: server.port,
    username: "root",
    keyFile,
  };
}

const ROOT_MARKER = "__UPDATER_UID__";

function isRootCheck(command: string): boolean {
  return command.includes(ROOT_MARKER);
}

function rootResponse(uid = "0\n") {
  return { stdout: `${ROOT_MARKER}${uid}`, code: 0 };
}

function responder(
  handle: (command: string) => ReturnType<MockCommandHandler> | undefined,
  rootOutput = "0\n",
  banner = "",
): MockCommandHandler {
  return (command) => {
    if (isRootCheck(command)) {
      return { stdout: `${banner}${ROOT_MARKER}${rootOutput}`, code: 0 };
    }
    return handle(command) ?? undefined;
  };
}

function createSink() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const commands: string[] = [];
  const infos: string[] = [];
  const sink: LogSink = {
    info: (message) => infos.push(message),
    command: (command) => commands.push(command),
    stdout: (chunk) => stdout.push(chunk),
    stderr: (chunk) => stderr.push(chunk),
  };
  return { sink, stdout, stderr, commands, infos };
}

describe("connectServer", () => {
  it("connects with the expected fingerprint and exposes a root executor", async () => {
    const commands: string[] = [];
    const server = await startServer((command) => {
      commands.push(command);
      if (isRootCheck(command)) {
        return rootResponse();
      }
      return { stdout: "ok" };
    });

    const connection = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    expect(connection.fingerprint).toBe(server.fingerprint);
    expect(connection.executor.isRoot).toBe(true);

    const result = await connection.executor.exec("printf ok");

    expect(result).toEqual({ stdout: "ok", stderr: "", code: 0 });
    expect(commands).toContain("bash -lc 'printf ok'");

    connection.executor.close();
    await vi.waitFor(() => expect(server.activeConnections()).toBe(0));
  });

  it("detects a non-root account with id -u despite a login-shell banner", async () => {
    const server = await startServer(
      responder(() => ({ stdout: "unused" }), "1000\n", "Welcome to the server\n"),
    );

    const connection = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    expect(connection.executor.isRoot).toBe(false);
    connection.executor.close();
  });

  it("ignores a login-shell banner before the root uid sentinel", async () => {
    const commands: string[] = [];
    const server = await startServer((command) => {
      commands.push(command);
      if (isRootCheck(command)) {
        return { stdout: `Welcome to the server\n${ROOT_MARKER}0\n`, code: 0 };
      }
      return { stdout: "" };
    });

    const connection = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    expect(connection.executor.isRoot).toBe(true);
    expect(commands[0]).toContain(ROOT_MARKER);
    expect(commands[0].startsWith("bash -lc ")).toBe(true);
    connection.executor.close();
  });

  it("wraps commands in bash -lc with safe single-quote escaping", async () => {
    const commands: string[] = [];
    const server = await startServer((command) => {
      commands.push(command);
      if (isRootCheck(command)) {
        return rootResponse();
      }
      return { stdout: "" };
    });
    const connection = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    await connection.executor.exec("echo 'a b' $HOME");

    expect(commands).toContain("bash -lc 'echo '\\''a b'\\'' $HOME'");
    connection.executor.close();
  });

  it("fails with HOST_KEY_MISMATCH before running any command", async () => {
    const commands: string[] = [];
    const server = await startServer((command) => {
      commands.push(command);
      return rootResponse();
    });

    await expect(
      connectServer({ ...input(server), hostKeyFingerprint: "SHA256:wrong" }, { keysDir }),
    ).rejects.toMatchObject({ code: "HOST_KEY_MISMATCH" });

    expect(commands).toEqual([]);
  });

  it("rejects a missing key file with KEY_NOT_FOUND", async () => {
    const server = await startServer(responder(() => ({ stdout: "0\n" })));

    await expect(
      connectServer(
        { ...input(server, "nope"), hostKeyFingerprint: server.fingerprint },
        { keysDir },
      ),
    ).rejects.toMatchObject({ code: "KEY_NOT_FOUND" });
  });

  it("rejects insecure key permissions with KEY_PERMISSIONS", async () => {
    const server = await startServer(responder(() => ({ stdout: "0\n" })));
    writeKey("unsafe", server.clientKey, 0o644);

    await expect(
      connectServer(
        { ...input(server, "unsafe"), hostKeyFingerprint: server.fingerprint },
        { keysDir },
      ),
    ).rejects.toMatchObject({ code: "KEY_PERMISSIONS" });
  });

  it("rejects a passphrase-protected key with KEY_DECRYPT_FAILED", async () => {
    const server = await startServer(responder(() => ({ stdout: "0\n" })));
    const encrypted = utils.generateKeyPairSync("ed25519", {
      passphrase: "secret",
      cipher: "aes256-ctr",
      rounds: 16,
    });
    writeKey("locked", encrypted.private);

    await expect(
      connectServer(
        { ...input(server, "locked"), hostKeyFingerprint: server.fingerprint },
        { keysDir },
      ),
    ).rejects.toMatchObject({ code: "KEY_DECRYPT_FAILED" });
  });

  it("maps authentication failures to SSH_AUTH_FAILED", async () => {
    const server = await startServer(
      responder(() => ({ stdout: "0\n" })),
      {
        rejectAuth: true,
      },
    );

    await expect(
      connectServer({ ...input(server), hostKeyFingerprint: server.fingerprint }, { keysDir }),
    ).rejects.toMatchObject({ code: "SSH_AUTH_FAILED" });
  });

  it("rejects a valid foreign key with SSH_AUTH_FAILED", async () => {
    const commands: string[] = [];
    const server = await startServer((command) => {
      commands.push(command);
      return rootResponse();
    });
    const foreign = utils.generateKeyPairSync("ed25519");
    // The expected key is `id_ed25519`. A valid but different key is written
    // under a name that sorts after it, so an implementation that ignores
    // `keyFile` and picks the first key would authenticate and fail this test.
    writeKey("zzz_foreign", foreign.private);

    await expect(
      connectServer(
        { ...input(server, "zzz_foreign"), hostKeyFingerprint: server.fingerprint },
        { keysDir },
      ),
    ).rejects.toMatchObject({ code: "SSH_AUTH_FAILED" });

    expect(commands).toEqual([]);
  });

  it("rejects an already-aborted connection signal before connecting", async () => {
    const server = await startServer(responder(() => ({ stdout: "0\n" })));
    const controller = new AbortController();
    controller.abort();

    await expect(
      connectServer(
        { ...input(server), hostKeyFingerprint: server.fingerprint },
        { keysDir },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: "SSH_CONNECT_FAILED" });

    expect(server.activeConnections()).toBe(0);
  });
});

describe("RemoteExecutor.exec", () => {
  it("returns stdout, stderr and the exit code", async () => {
    const server = await startServer(
      responder(() => ({ stdout: "out\n", stderr: "err\n", code: 2 })),
    );
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    const result = await executor.exec("false");

    expect(result).toEqual({ stdout: "out\n", stderr: "err\n", code: 2 });
    executor.close();
  });

  it("rejects a command terminated by a signal instead of reporting success", async () => {
    const server = await startServer((command, stream) => {
      if (isRootCheck(command)) {
        return rootResponse();
      }
      stream.write("partial\n");
      stream.exit("SIGKILL");
      stream.end();
    });
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    await expect(executor.exec("kill me")).rejects.toMatchObject({
      code: "COMMAND_FAILED",
      message: expect.stringContaining("SIGKILL"),
    });

    executor.close();
  });

  it("maps a command timeout to COMMAND_TIMEOUT and closes the channel", async () => {
    const server = await startServer((command) => {
      if (isRootCheck(command)) {
        return rootResponse();
      }
      // Never finish the stream: the client timeout must win.
      return undefined;
    });
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    await expect(executor.exec("sleep 1000", { timeoutMs: 50 })).rejects.toMatchObject({
      code: "COMMAND_TIMEOUT",
    });

    executor.close();
  });

  it("caps stdout and stderr at maxBytes", async () => {
    const server = await startServer(
      responder(() => ({
        stdout: Buffer.alloc(100, "x"),
        stderr: Buffer.alloc(50, "y"),
        code: 0,
      })),
    );
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    const result = await executor.exec("big", { maxBytes: 10 });

    expect(result.stdout).toBe("x".repeat(10));
    expect(result.stderr).toBe("y".repeat(10));
    executor.close();
  });
});

describe("RemoteExecutor.stream", () => {
  it("forwards stdout/stderr to the log sink and returns the result", async () => {
    const server = await startServer(async (command, stream) => {
      if (isRootCheck(command)) {
        return rootResponse();
      }
      stream.write("one");
      stream.stderr.write("two");
      await new Promise((resolve) => setTimeout(resolve, 10));
      stream.write("three");
      stream.exit(4);
      stream.end();
    });
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );
    const { sink, stdout, stderr, commands } = createSink();

    const result = await executor.stream("do it", sink);

    expect(result).toEqual({ stdout: "onethree", stderr: "two", code: 4 });
    expect(stdout.join("")).toBe("onethree");
    expect(stderr.join("")).toBe("two");
    expect(commands).toEqual(["do it"]);
    executor.close();
  });

  it("aborts an in-flight stream when the AbortSignal fires", async () => {
    let notifyReceived: (() => void) | undefined;
    const received = new Promise<void>((resolve) => {
      notifyReceived = resolve;
    });
    const server = await startServer((command) => {
      if (isRootCheck(command)) {
        return rootResponse();
      }
      notifyReceived?.();
      // Never finish the stream; the abort signal must stop it.
      return undefined;
    });
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );
    const { sink } = createSink();
    const controller = new AbortController();

    const pending = executor.stream("hang", sink, {
      signal: controller.signal,
      timeoutMs: 5_000,
    });
    await received;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: "COMMAND_FAILED" });
    executor.close();
  });
});

describe("RemoteExecutor.readFile", () => {
  it("reads a remote file over SFTP", async () => {
    const server = await startServer(
      responder(() => ({ stdout: "" })),
      {
        files: { "/etc/os-release": "ID=debian\nVERSION_ID=12\n" },
      },
    );
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    await expect(executor.readFile("/etc/os-release")).resolves.toBe("ID=debian\nVERSION_ID=12\n");
    executor.close();
  });

  it("refuses files larger than maxBytes", async () => {
    const server = await startServer(
      responder(() => ({ stdout: "" })),
      {
        files: { "/srv/large": "x".repeat(100) },
      },
    );
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    await expect(executor.readFile("/srv/large", 10)).rejects.toMatchObject({
      code: "COMMAND_FAILED",
    });
    executor.close();
  });

  it("rejects unsafe remote paths before opening SFTP", async () => {
    const server = await startServer(responder(() => ({ stdout: "" })));
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    await expect(executor.readFile("relative/path")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    await expect(executor.readFile("/srv/../etc/passwd")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    executor.close();
  });

  it("aborts an in-flight read when the AbortSignal fires", async () => {
    let notifyRead: (() => void) | undefined;
    const readReceived = new Promise<void>((resolve) => {
      notifyRead = resolve;
    });
    const server = await startServer(responder(() => ({ stdout: "" })), {
      files: { "/etc/os-release": "ID=debian\nVERSION_ID=12\n" },
      hangSftpReads: true,
      onSftpRead: () => notifyRead?.(),
    });
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );
    const controller = new AbortController();

    const pending = executor.readFile("/etc/os-release", undefined, {
      signal: controller.signal,
    });
    await readReceived;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: "COMMAND_FAILED" });
    executor.close();
    await vi.waitFor(() => expect(server.activeConnections()).toBe(0));
  });

  it("rejects a stalled read with COMMAND_TIMEOUT and ends the SFTP session", async () => {
    const server = await startServer(responder(() => ({ stdout: "" })), {
      files: { "/etc/os-release": "ID=debian\nVERSION_ID=12\n" },
      hangSftpReads: true,
    });
    const { executor } = await connectServer(
      { ...input(server), hostKeyFingerprint: server.fingerprint },
      { keysDir },
    );

    await expect(
      executor.readFile("/etc/os-release", undefined, { timeoutMs: 50 }),
    ).rejects.toMatchObject({ code: "COMMAND_TIMEOUT" });

    executor.close();
    await vi.waitFor(() => expect(server.activeConnections()).toBe(0));
  });
});

describe("probeServer", () => {
  it("returns the host fingerprint without running commands and closes the connection", async () => {
    const commands: string[] = [];
    const server = await startServer((command) => {
      commands.push(command);
      return rootResponse();
    });

    const probe = await probeServer(input(server), { keysDir });

    expect(probe).toEqual({ fingerprint: server.fingerprint });
    expect(commands).toEqual([]);
    await vi.waitFor(() => expect(server.activeConnections()).toBe(0));
  });
});
