import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger, getLogger, resetLoggerForTests, setLogger } from "@/lib/logger";

afterEach(() => {
  resetLoggerForTests();
});

describe("createLogger", () => {
  it("redacts cookies, authorization, env, keys, request bodies, and SSH output", () => {
    const output: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        output.push(String(chunk));
        callback();
      },
    });
    const logger = createLogger("info", stream);

    logger.info(
      {
        cookie: "updater_session=secret-cookie",
        authorization: "Bearer secret-token",
        password: "secret-password",
        sshPassword: "secret-ssh-password",
        passwordEncrypted: "v1:secret:ciphertext",
        credentials: { password: "nested-secret-password" },
        env: { ADMIN_PASSWORD: "secret-admin-password" },
        requestBody: { sessionSecret: "secret-session" },
        privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----",
        sshOutput: "remote secret output",
        safe: "visible",
      },
      "redaction check",
    );

    const raw = output.join("");
    const line = JSON.parse(raw) as Record<string, unknown>;

    expect(line.safe).toBe("visible");
    for (const field of [
      "cookie",
      "authorization",
      "password",
      "sshPassword",
      "passwordEncrypted",
      "credentials",
      "env",
      "requestBody",
      "privateKey",
      "sshOutput",
    ]) {
      expect(line[field]).toBe("[REDACTED]");
    }
    expect(raw).not.toContain("secret-cookie");
    expect(raw).not.toContain("secret-token");
    expect(raw).not.toContain("secret-ssh-password");
    expect(raw).not.toContain("nested-secret-password");
    expect(raw).not.toContain("v1:secret:ciphertext");
    expect(raw).not.toContain("secret-admin-password");
    expect(raw).not.toContain("remote secret output");
  });

  it("mutes all output at the silent level", () => {
    const output: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        output.push(String(chunk));
        callback();
      },
    });
    setLogger(createLogger("silent", stream));

    getLogger().error({ event: "test" }, "must not appear");

    expect(output).toEqual([]);
  });

  it("uses the configured process logger for error events with redacted fields", () => {
    const output: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        output.push(String(chunk));
        callback();
      },
    });
    setLogger(createLogger("error", stream));

    getLogger().error(
      { event: "worker.tick_failed", password: "do-not-log", error: "database busy" },
      "worker tick failed",
    );

    const line = JSON.parse(output.join("")) as Record<string, unknown>;
    expect(line.event).toBe("worker.tick_failed");
    expect(line.password).toBe("[REDACTED]");
    expect(line.error).toBe("database busy");
  });
});
