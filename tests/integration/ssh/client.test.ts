import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { utils } from "ssh2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectServer, probeServer } from "@/lib/ssh/connection";
import { fingerprintFromKey } from "@/lib/ssh/fingerprint";
import type { ExecResult, LogSink } from "@/lib/ssh/types";
import { startMockSshServer, type MockCommandResult } from "../../helpers/ssh-server";

const USERNAME = "root";
const ENCRYPTED_PASSPHRASE = "test-passphrase";
let keysDir: string;
let connectionInput: { host: string; username: string; keyFile: string };
let encryptedKeyFile: string;

beforeAll(() => {
  keysDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-ssh-keys-"));
  let privateKey = "";

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = utils.generateKeyPairSync("ed25519").private;

    if (!(utils.parseKey(candidate) instanceof Error)) {
      privateKey = candidate;
      break;
    }
  }

  if (privateKey.length === 0) {
    throw new Error("Failed to generate a client key");
  }

  const keyPath = path.join(keysDir, "id_ed25519");
  fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);

  encryptedKeyFile = "id_ed25519_encrypted";
  const encryptedPath = path.join(keysDir, encryptedKeyFile);
  let encrypted = "";

  // Rare crypto generation failures under parallel test load should retry
  // instead of turning every passphrase test into a malformed-key failure.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = utils.generateKeyPairSync("ed25519", {
      passphrase: ENCRYPTED_PASSPHRASE,
      cipher: "aes256-ctr",
      rounds: 16,
    }).private;

    if (!(utils.parseKey(candidate, ENCRYPTED_PASSPHRASE) instanceof Error)) {
      encrypted = candidate;
      break;
    }
  }
  if (encrypted.length === 0) {
    throw new Error("Failed to generate an encrypted client key");
  }

  fs.writeFileSync(encryptedPath, encrypted, { mode: 0o600 });
  fs.chmodSync(encryptedPath, 0o600);

  connectionInput = { host: "127.0.0.1", username: USERNAME, keyFile: "id_ed25519" };
});

afterAll(() => {
  fs.rmSync(keysDir, { recursive: true, force: true });
});

class RecordingSink implements LogSink {
  readonly infoMessages: string[] = [];
  readonly stdoutChunks: string[] = [];
  readonly stderrChunks: string[] = [];
  readonly commands: string[] = [];

  info(message: string): void {
    this.infoMessages.push(message);
  }

  stdout(chunk: string): void {
    this.stdoutChunks.push(chunk);
  }

  stderr(chunk: string): void {
    this.stderrChunks.push(chunk);
  }

  command(command: string): void {
    this.commands.push(command);
  }
}

function handlerFor(
  commandHandler: (command: string) => MockCommandResult,
): (command: string) => MockCommandResult {
  return (command) => {
    if (command.includes("id -u")) {
      return { stdout: "0\n", code: 0 };
    }

    return commandHandler(command);
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now();

  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function expectRejectsCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe("SSH client", () => {
  it("connects with a matching host key, identifies root and executes a command", async () => {
    const server = await startMockSshServer({
      handler: handlerFor((command) =>
        command.includes("printf ok")
          ? { stdout: "ok", stderr: "", code: 0 }
          : { stdout: "unexpected", code: 1 },
      ),
    });

    try {
      expect(fingerprintFromKey(server.hostKey)).toBe(server.fingerprint);

      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      try {
        expect(connection.fingerprint).toBe(server.fingerprint);
        expect(connection.executor.isRoot).toBe(true);
        expect(server.authAttempts).toBeGreaterThan(0);
        expect(server.commands.some((command) => command.includes("id -u"))).toBe(true);

        const result = await connection.executor.exec("printf ok", { timeoutMs: 2_000 });

        expect(result).toEqual<ExecResult>({ stdout: "ok", stderr: "", code: 0 });
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("rejects a host key mismatch before any authentication or command", async () => {
    const server = await startMockSshServer({
      handler: () => ({ stdout: "must not run", code: 0 }),
    });

    try {
      await expectRejectsCode(
        connectServer(
          { ...connectionInput, port: server.port, hostKeyFingerprint: "SHA256:wrong" },
          { keysDir },
        ),
        "HOST_KEY_MISMATCH",
      );

      expect(server.authAttempts).toBe(0);
      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("probes the host key without authentication, commands or persistence", async () => {
    const server = await startMockSshServer({
      handler: () => ({ stdout: "unexpected", code: 0 }),
    });

    try {
      const probe = await probeServer({ host: "127.0.0.1", port: server.port, username: USERNAME });

      expect(probe.fingerprint).toBe(server.fingerprint);
      expect(server.authAttempts).toBe(0);
      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("detects a host key rotation between probe and confirm", async () => {
    const server = await startMockSshServer({
      handler: () => ({ stdout: "must not run", code: 0 }),
    });

    try {
      const probe = await probeServer({ host: "127.0.0.1", port: server.port, username: USERNAME });
      await server.rotateHostKey();

      expect(server.fingerprint).not.toBe(probe.fingerprint);
      await expectRejectsCode(
        connectServer(
          { ...connectionInput, port: server.port, hostKeyFingerprint: probe.fingerprint },
          { keysDir },
        ),
        "HOST_KEY_MISMATCH",
      );

      expect(server.authAttempts).toBe(0);
      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("enforces the exec timeout and rejects with COMMAND_TIMEOUT", async () => {
    const server = await startMockSshServer({
      handler: handlerFor((command) =>
        command.includes("sleep 60") ? { keepOpen: true } : { stdout: "", code: 0 },
      ),
    });

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      try {
        await expectRejectsCode(
          connection.executor.exec("sleep 60", { timeoutMs: 100 }),
          "COMMAND_TIMEOUT",
        );
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("limits stdout and stderr for exec and stream without losing log ordering", async () => {
    const server = await startMockSshServer({
      handler: handlerFor((command) =>
        command.includes("limits")
          ? { stdout: "abcdefghij", stderr: "0123456789", code: 7 }
          : { stdout: "", code: 0 },
      ),
    });

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      try {
        const result = await connection.executor.exec("limits", { maxBytes: 4 });
        expect(result).toEqual<ExecResult>({
          stdout: "abcd",
          stderr: "0123",
          code: 7,
          truncated: true,
        });

        const sink = new RecordingSink();
        const streamed = await connection.executor.stream("limits", sink, { maxBytes: 4 });

        expect(streamed).toEqual<ExecResult>({
          stdout: "abcd",
          stderr: "0123",
          code: 7,
          truncated: true,
        });
        expect(sink.commands).toEqual(["limits"]);
        expect(sink.stdoutChunks.join("")).toBe("abcd");
        expect(sink.stderrChunks.join("")).toBe("0123");
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("does not report truncation when output exactly fills the byte limit", async () => {
    const server = await startMockSshServer({
      handler: handlerFor((command) =>
        command.includes("exact-limit")
          ? { stdout: "abcd", stderr: "0123", code: 0 }
          : { stdout: "", code: 0 },
      ),
    });

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      try {
        await expect(
          connection.executor.exec("exact-limit", { maxBytes: 4 }),
        ).resolves.toEqual<ExecResult>({
          stdout: "abcd",
          stderr: "0123",
          code: 0,
        });
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("reports a signal-terminated command as a nonzero shell exit code", async () => {
    const server = await startMockSshServer({
      handler: handlerFor((command) => {
        if (command.includes("killed")) {
          return { stdout: "partial output", stderr: "killed by kernel", signal: "KILL" };
        }
        if (command.includes("segv")) {
          return { stdout: "segv output", signal: "SEGV" };
        }

        return { stdout: "", code: 0 };
      }),
    });

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      try {
        await expect(connection.executor.exec("killed")).resolves.toEqual<ExecResult>({
          stdout: "partial output",
          stderr: "killed by kernel",
          code: 137,
        });
        await expect(connection.executor.exec("segv")).resolves.toEqual<ExecResult>({
          stdout: "segv output",
          stderr: "",
          code: 139,
        });
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("reads SFTP files with a byte limit", async () => {
    const server = await startMockSshServer({
      handler: handlerFor(() => ({ stdout: "", code: 0 })),
      files: { "/etc/os-release": "NAME=Test\nVERSION=1\n" },
    });

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      try {
        await expect(connection.executor.readFile("/etc/os-release", 1_024)).resolves.toBe(
          "NAME=Test\nVERSION=1\n",
        );
        await expectRejectsCode(
          connection.executor.readFile("/etc/os-release", 5),
          "COMMAND_FAILED",
        );
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("closes the SFTP subsystem after every successful read", async () => {
    const server = await startMockSshServer({
      handler: handlerFor(() => ({ stdout: "", code: 0 })),
      files: { "/etc/os-release": "NAME=Test\nVERSION=1\n" },
    });

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      try {
        for (let index = 0; index < 12; index += 1) {
          await expect(connection.executor.readFile("/etc/os-release", 1_024)).resolves.toBe(
            "NAME=Test\nVERSION=1\n",
          );
        }

        await waitFor(() => server.activeSftpSessions === 0, 1_000);
        expect(server.activeSftpSessions).toBe(0);
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("closes the SFTP subsystem after a read error", async () => {
    const server = await startMockSshServer({
      handler: handlerFor(() => ({ stdout: "", code: 0 })),
      files: { "/etc/os-release": "NAME=Test\nVERSION=1\n" },
    });

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      try {
        await expectRejectsCode(
          connection.executor.readFile("/etc/os-release", 5),
          "COMMAND_FAILED",
        );
        await waitFor(() => server.activeSftpSessions === 0, 1_000);
        expect(server.activeSftpSessions).toBe(0);
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("settles a pending command exactly once when the executor closes", async () => {
    const server = await startMockSshServer({
      handler: handlerFor((command) =>
        command.includes("sleep 60") ? { keepOpen: true } : { stdout: "", code: 0 },
      ),
    });

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      const pending = connection.executor.exec("sleep 60", { timeoutMs: 5_000 });
      await waitFor(() => server.commands.some((command) => command.includes("sleep 60")));

      let settlements = 0;
      const observed = pending.then(
        () => {
          settlements += 1;
        },
        (error: unknown) => {
          settlements += 1;
          throw error;
        },
      );

      connection.executor.close();
      connection.executor.close();

      await expect(observed).rejects.toMatchObject({ code: "SSH_CONNECT_FAILED" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settlements).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("does not re-execute after a disconnect and still bounds stream output", async () => {
    const server = await startMockSshServer({
      handler: handlerFor((command) =>
        command.includes("disconnect")
          ? { stdout: "abcdefgh", stderr: "uvwxyz", disconnect: true, delayMs: 20 }
          : { stdout: "", code: 0 },
      ),
    });

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
      );

      try {
        const sink = new RecordingSink();
        await expectRejectsCode(
          connection.executor.stream("disconnect", sink, { maxBytes: 4 }),
          "SSH_CONNECT_FAILED",
        );

        expect(sink.stdoutChunks.join("")).toBe("abcd");
        expect(sink.stderrChunks.join("")).toBe("uvwx");

        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(server.commands.filter((command) => command.includes("disconnect"))).toHaveLength(1);
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("rejects a passphrase-protected key before connecting", async () => {
    const encrypted = utils.generateKeyPairSync("ed25519", {
      passphrase: "test-passphrase",
      cipher: "aes256-ctr",
      rounds: 16,
    });
    const keyPath = path.join(keysDir, "encrypted_key");
    fs.writeFileSync(keyPath, encrypted.private, { mode: 0o600 });
    fs.chmodSync(keyPath, 0o600);

    const server = await startMockSshServer({
      handler: () => ({ stdout: "", code: 0 }),
    });

    try {
      await expectRejectsCode(
        connectServer(
          {
            host: "127.0.0.1",
            port: server.port,
            username: USERNAME,
            keyFile: "encrypted_key",
            hostKeyFingerprint: server.fingerprint,
          },
          { keysDir },
        ),
        "KEY_DECRYPT_FAILED",
      );

      expect(server.authAttempts).toBe(0);
      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
      fs.rmSync(keyPath, { force: true });
    }
  });

  it("connects with a stored passphrase for an encrypted key", async () => {
    const server = await startMockSshServer({
      handler: handlerFor(() => ({ stdout: "", code: 0 })),
    });

    try {
      const connection = await connectServer(
        {
          ...connectionInput,
          keyFile: encryptedKeyFile,
          port: server.port,
          hostKeyFingerprint: server.fingerprint,
        },
        {
          keysDir,
          keyPassphrase: (keyFile) =>
            keyFile === encryptedKeyFile ? ENCRYPTED_PASSPHRASE : undefined,
        },
      );

      try {
        expect(connection.executor.isRoot).toBe(true);
        expect(server.authAttempts).toBeGreaterThan(0);
        expect(server.commands.some((command) => command.includes("id -u"))).toBe(true);
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("rejects a wrong passphrase before authentication", async () => {
    const server = await startMockSshServer({
      handler: () => ({ stdout: "must not run", code: 0 }),
    });

    try {
      await expectRejectsCode(
        connectServer(
          {
            ...connectionInput,
            keyFile: encryptedKeyFile,
            port: server.port,
            hostKeyFingerprint: server.fingerprint,
          },
          { keysDir, keyPassphrase: () => "wrong-passphrase" },
        ),
        "KEY_DECRYPT_FAILED",
      );

      expect(server.authAttempts).toBe(0);
      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("still refuses a host key mismatch before authentication when a passphrase exists", async () => {
    const server = await startMockSshServer({
      handler: () => ({ stdout: "must not run", code: 0 }),
    });

    try {
      await expectRejectsCode(
        connectServer(
          {
            ...connectionInput,
            keyFile: encryptedKeyFile,
            port: server.port,
            hostKeyFingerprint: "SHA256:wrong",
          },
          { keysDir, keyPassphrase: () => ENCRYPTED_PASSPHRASE },
        ),
        "HOST_KEY_MISMATCH",
      );

      expect(server.authAttempts).toBe(0);
      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("authenticates with a password without reading a key file", async () => {
    const password = "  correct horse battery staple  ";
    const server = await startMockSshServer({
      handler: handlerFor(() => ({ stdout: "", code: 0 })),
      passwordAuth: { username: USERNAME, password },
    });

    try {
      const connection = await connectServer(
        {
          host: "127.0.0.1",
          port: server.port,
          username: USERNAME,
          authMethod: "password",
          password,
          hostKeyFingerprint: server.fingerprint,
        },
        { keysDir: path.join(keysDir, "missing-directory") },
      );

      try {
        expect(connection.executor.isRoot).toBe(true);
        expect(server.passwordAttempts).toBeGreaterThan(0);
        expect(server.commands.some((command) => command.includes("id -u"))).toBe(true);
      } finally {
        connection.executor.close();
      }
    } finally {
      await server.close();
    }
  });

  it("rejects a wrong password without a command and without echoing the secret", async () => {
    const password = "correct-password";
    const server = await startMockSshServer({
      handler: () => ({ stdout: "must not run", code: 0 }),
      passwordAuth: { username: USERNAME, password },
    });

    try {
      const rejected = connectServer(
        {
          host: "127.0.0.1",
          port: server.port,
          username: USERNAME,
          authMethod: "password",
          password: "wrong-password",
          hostKeyFingerprint: server.fingerprint,
        },
        { keysDir },
      );

      await expect(rejected).rejects.toMatchObject({ code: "SSH_AUTH_FAILED" });
      await rejected.catch((error: unknown) => {
        expect(String(error)).not.toContain("wrong-password");
      });

      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("checks the host key before password authentication", async () => {
    const server = await startMockSshServer({
      handler: () => ({ stdout: "must not run", code: 0 }),
      passwordAuth: { username: USERNAME, password: "secret" },
    });

    try {
      await expect(
        connectServer(
          {
            host: "127.0.0.1",
            port: server.port,
            username: USERNAME,
            authMethod: "password",
            password: "secret",
            hostKeyFingerprint: "SHA256:wrong",
          },
          { keysDir },
        ),
      ).rejects.toMatchObject({ code: "HOST_KEY_MISMATCH" });

      expect(server.authAttempts).toBe(0);
      expect(server.passwordAttempts).toBe(0);
      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("rejects missing password material before authentication", async () => {
    const server = await startMockSshServer({
      handler: () => ({ stdout: "must not run", code: 0 }),
      passwordAuth: { username: USERNAME, password: "secret" },
    });

    try {
      await expect(
        connectServer(
          {
            host: "127.0.0.1",
            port: server.port,
            username: USERNAME,
            authMethod: "password",
            hostKeyFingerprint: server.fingerprint,
          },
          { keysDir },
        ),
      ).rejects.toMatchObject({ code: "SSH_PASSWORD_INVALID" });

      expect(server.authAttempts).toBe(0);
      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("aborts a pending connection before authentication", async () => {
    const server = await startMockSshServer({
      handler: () => ({ stdout: "", code: 0 }),
    });
    const controller = new AbortController();
    controller.abort();

    try {
      await expectRejectsCode(
        connectServer(
          { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
          { keysDir },
          controller.signal,
        ),
        "SSH_CONNECT_FAILED",
      );

      expect(server.authAttempts).toBe(0);
      expect(server.commands).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("closes the executor when the connection signal aborts", async () => {
    const server = await startMockSshServer({
      handler: handlerFor(() => ({ stdout: "", code: 0 })),
    });
    const controller = new AbortController();

    try {
      const connection = await connectServer(
        { ...connectionInput, port: server.port, hostKeyFingerprint: server.fingerprint },
        { keysDir },
        controller.signal,
      );

      controller.abort();
      await new Promise((resolve) => setImmediate(resolve));

      await expectRejectsCode(connection.executor.exec("printf ok"), "SSH_CONNECT_FAILED");
    } finally {
      await server.close();
    }
  });

  it("enforces a connect timeout when the peer never completes the handshake", async () => {
    const sockets = new Set<net.Socket>();
    const rawServer = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });

    await new Promise<void>((resolve, reject) => {
      rawServer.once("error", reject);
      rawServer.listen(0, "127.0.0.1", resolve);
    });

    const address = rawServer.address();

    if (address === null || typeof address === "string") {
      throw new Error("Expected an IPv4 address");
    }

    try {
      await expectRejectsCode(
        connectServer(
          {
            ...connectionInput,
            port: address.port,
            hostKeyFingerprint: "SHA256:whatever",
          },
          { keysDir, connectTimeoutMs: 150 },
        ),
        "SSH_CONNECT_FAILED",
      );
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => rawServer.close(() => resolve()));
    }
  });
});
