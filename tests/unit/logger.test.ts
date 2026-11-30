import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "@/lib/logger";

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
      "env",
      "requestBody",
      "privateKey",
      "sshOutput",
    ]) {
      expect(line[field]).toBe("[REDACTED]");
    }
    expect(raw).not.toContain("secret-cookie");
    expect(raw).not.toContain("secret-token");
    expect(raw).not.toContain("secret-admin-password");
    expect(raw).not.toContain("remote secret output");
  });
});
