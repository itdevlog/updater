import { JobTable } from "@/components/jobs/JobTable";
import { getDb } from "@/lib/db";
import { listServers } from "@/lib/db/repositories/servers";
import { isJobKind, isJobStatus, type JobKind, type JobStatus } from "@/lib/domain/job";
import { getLocale, t } from "@/lib/i18n/server";
import type { JobListFilter } from "@/lib/jobs/types";
import { getJobsPageData } from "@/lib/views/jobs";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function readPositiveInteger(value: string | string[] | undefined, fallback: number): number {
  const raw = first(value);
  if (raw === undefined || !/^\d+$/.test(raw)) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : fallback;
}

function readOptional(value: string | string[] | undefined): string | undefined {
  const raw = first(value);
  return raw === undefined || raw === "" ? undefined : raw;
}

export default async function JobsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const db = getDb();
  const locale = await getLocale(db);

  const statusValue = first(params.status);
  const kindValue = first(params.kind);
  const filter: JobListFilter = {
    status:
      statusValue !== undefined && isJobStatus(statusValue)
        ? (statusValue as JobStatus)
        : undefined,
    kind: kindValue !== undefined && isJobKind(kindValue) ? (kindValue as JobKind) : undefined,
    serverId: readOptional(params.serverId),
    batchId: readOptional(params.batchId),
  };
  const page = readPositiveInteger(params.page, 1);
  const data = await getJobsPageData(db, filter, {
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  });

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t(locale, "jobs.title")}
        </h1>
        <p className="text-muted-foreground text-sm">{t(locale, "jobs.description")}</p>
      </div>

      <JobTable
        batchProgress={data.batchProgress}
        filter={filter}
        limit={PAGE_SIZE}
        page={page}
        rows={data.rows}
        servers={listServers(db).map((server) => ({ id: server.id, name: server.name }))}
        total={data.total}
      />
    </div>
  );
}
