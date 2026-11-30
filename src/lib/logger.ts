import pino from "pino";

export type Logger = pino.Logger;

const REDACT_PATHS = [
  "cookie",
  "set-cookie",
  "authorization",
  "password",
  "adminPassword",
  "sessionSecret",
  "secret",
  "token",
  "env",
  "body",
  "requestBody",
  "req.headers.authorization",
  "req.headers.cookie",
  "request.headers.authorization",
  "request.headers.cookie",
  "headers.authorization",
  "headers.cookie",
  'headers["set-cookie"]',
  "privateKey",
  "privateKeyPem",
  "key",
  "keyPem",
  "passphrase",
  "sshOutput",
  "stdout",
  "stderr",
];

/**
 * Creates the application logger. Only structured metadata is accepted by our
 * call sites; known credentials and SSH output are redacted defensively.
 */
export function createLogger(level: string, destination?: pino.DestinationStream): Logger {
  return pino(
    {
      level,
      base: undefined,
      redact: {
        paths: REDACT_PATHS,
        censor: "[REDACTED]",
      },
    },
    destination,
  );
}
