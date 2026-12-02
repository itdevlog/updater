import type { JobRow } from "@/lib/db/schema";
import { parseJobResult, type JobResult } from "@/lib/domain/job";

export interface JobDto {
  id: string;
  kind: string;
  serverId: string;
  serviceId: string | null;
  batchId: string | null;
  status: string;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  logBytes: number;
  createdBy: string;
  cancelRequestedAt: number | null;
  result: JobResult | null;
}

export interface JobDetailDto extends JobDto {
  payload: unknown;
}

export function toJobDto(row: JobRow): JobDto {
  return {
    id: row.id,
    kind: row.kind,
    serverId: row.serverId,
    serviceId: row.serviceId,
    batchId: row.batchId,
    status: row.status,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    exitCode: row.exitCode,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    logBytes: row.logBytes,
    createdBy: row.createdBy,
    cancelRequestedAt: row.cancelRequestedAt,
    result: safeParseResult(row.result),
  };
}

export function toJobDetailDto(row: JobRow): JobDetailDto {
  return {
    ...toJobDto(row),
    payload: parseJson(row.payload),
  };
}

function safeParseResult(value: string | null): JobResult | null {
  try {
    return parseJobResult(value);
  } catch {
    return null;
  }
}

function parseJson(value: string | null): unknown {
  if (value === null || value === "") {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
