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
  "sshPassword",
  "passwordEncrypted",
  "credentials",
  "body.password",
  "request.body.password",
  "server.password",
  "server.passwordEncrypted",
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

let applicationLogger: Logger | undefined;
let fallbackLogger: Logger | undefined;

/** Installs the process logger created from validated `env.logLevel`. */
export function setLogger(logger: Logger): void {
  applicationLogger = logger;
}

/**
 * Returns the process logger. Before runtime initialization (for example in a
 * unit test) it is silent so background catches still have a safe sink.
 */
export function getLogger(): Logger {
  return (applicationLogger ??= fallbackLogger ?? (fallbackLogger = createLogger("silent")));
}

/** Test-only seam; production configures the logger once during startup. */
export function resetLoggerForTests(): void {
  applicationLogger = undefined;
}
