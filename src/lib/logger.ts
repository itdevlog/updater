import pino from "pino";

import { LOG_LEVELS, type LogLevel } from "@/lib/config/env";

export type Logger = pino.Logger;

export function createLogger(level: string = "info"): Logger {
  const resolved = (LOG_LEVELS as readonly string[]).includes(level) ? (level as LogLevel) : "info";

  return pino({
    level: resolved,
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
