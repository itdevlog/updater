import { JobTable } from "@/components/jobs/JobTable";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/db/repositories/settings";
import { t } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";
import { jobListQuerySchema } from "@/lib/validation/job";
import { getJobsPageData } from "@/lib/views/jobs";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function JobsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const db = getDb();
  const locale = await getLocale(db);
  const settings = getSettings(db);
  const parsed = jobListQuerySchema.safeParse(normalize(await searchParams));
  const query = parsed.success ? parsed.data : jobListQuerySchema.parse({ page: 1, pageSize: 50 });
  const pageSize = query.pageSize as 50 | 100;
  const filter = {
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.kind === undefined ? {} : { kind: query.kind }),
    ...(query.serverId === undefined ? {} : { serverId: query.serverId }),
    ...(query.batchId === undefined ? {} : { batchId: query.batchId }),
  };
  const data = await getJobsPageData(db, filter, { page: query.page, pageSize });

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t(locale, "jobs.title")}</h1>
        <p className="text-muted-foreground text-sm">{t(locale, "jobs.description")}</p>
      </div>
      <JobTable
        batchCounts={data.batchCounts}
        batchHasWarnings={data.batchHasWarnings}
        batchItemOutcomes={data.batchItemOutcomes}
        batchItems={data.batchItems}
        batchOutcomeCounts={data.batchOutcomeCounts}
        filters={{
          ...(query.status === undefined ? {} : { status: query.status }),
          ...(query.kind === undefined ? {} : { kind: query.kind }),
          ...(query.batchId === undefined ? {} : { batchId: query.batchId }),
          ...(query.serverId === undefined ? {} : { serverId: query.serverId }),
        }}
        page={query.page}
        pageSize={pageSize}
        rows={data.rows}
        timezone={settings.timezone}
        total={data.total}
      />
    </section>
  );
}

function normalize(params: SearchParams): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [key, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined && first.length > 0) {
      result[key] = first;
    }
  }

  return result;
}
