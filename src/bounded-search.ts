import { z } from "zod";

export class AnalyticsQueryError extends Error {}

export interface DashboardContext {
  timeRange?: { start: string; end: string } | undefined;
  measurementType?: string | undefined;
  filters?:
    | {
        clients?: string[] | undefined;
        subjects?: string[] | undefined;
        tags?: string[] | undefined;
        clientUuids?: string[] | undefined;
      }
    | undefined;
}

const field = z
  .string()
  .regex(/^(?:@timestamp|[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)*)$/)
  .max(180);
const value = z.union([z.string().max(1024), z.number(), z.boolean()]);
const direction = z.enum(["asc", "desc"]);
const one = <T extends z.ZodType>(v: T) =>
  z
    .record(field, v)
    .refine((o) => Object.keys(o).length === 1, "Expected one field");
const range = z
  .strictObject({
    gt: value.optional(),
    gte: value.optional(),
    lt: value.optional(),
    lte: value.optional(),
  })
  .refine((o) => Object.keys(o).length > 0);
const leaf = z.union([
  z.strictObject({ term: one(value) }),
  z.strictObject({ terms: one(z.array(value).min(1).max(100)) }),
  z.strictObject({ range: one(range) }),
  z.strictObject({ exists: z.strictObject({ field }) }),
  z.strictObject({ match: one(value) }),
  z.strictObject({ match_phrase: one(z.string()) }),
  z.strictObject({ prefix: one(z.string().max(128)) }),
  z.strictObject({ match_all: z.strictObject({}) }),
]);
function bool(child: z.ZodType) {
  const clauses = z.union([child, z.array(child).min(1).max(32)]).optional();
  return z.strictObject({
    bool: z.strictObject({
      must: clauses,
      filter: clauses,
      should: clauses,
      must_not: clauses,
      minimum_should_match: z.number().int().min(0).optional(),
    }),
  });
}
const query = z.union([leaf, bool(z.union([leaf, bool(leaf)]))]);
const sortField = one(
  z.union([direction, z.strictObject({ order: direction })]),
);
export const indexScope = z
  .enum([
    "web",
    "video",
    "network",
    "speedtest",
    "conferencing",
    "gaming",
    "error_events",
  ])
  .optional()
  .describe(
    "Limit the search to one measurement index family. Omit for all families except error_events.",
  );
export const boundedOptions = {
  size: z.number().int().min(0).max(100).optional(),
  source_only: z.boolean().optional(),
};
const bodySchema = z.strictObject({
  ...boundedOptions,
  index_scope: indexScope,
  query: query.optional(),
  track_total_hits: z.boolean().optional(),
  _source: z.union([z.boolean(), z.array(field).min(1).max(50)]).optional(),
  sort: z
    .union([sortField, z.array(z.union([field, sortField])).max(3)])
    .optional(),
  aggs: z.record(z.string(), z.unknown()).optional(),
  aggregations: z.record(z.string(), z.unknown()).optional(),
});
const metrics = new Set([
  "avg",
  "min",
  "max",
  "sum",
  "stats",
  "cardinality",
  "value_count",
  "percentiles",
]);
const metric = z.strictObject({ field });
const terms = z.strictObject({
  field,
  size: z.number().int().positive().max(100).optional(),
  order: z
    .record(z.union([field, z.enum(["_count", "_key"])]), direction)
    .optional(),
});
const intervalMillis = {
  "1h": 3600000,
  "1d": 86400000,
  "1w": 604800000,
  "1M": 2419200000,
  hour: 3600000,
  day: 86400000,
  week: 604800000,
  month: 2419200000,
};
const histogram = z.strictObject({
  field: z.literal("@timestamp"),
  calendar_interval: z.enum(intervalMillisKeys()).optional(),
  fixed_interval: z.enum(["1h", "1d"]).optional(),
  time_zone: z.string().max(64).optional(),
  min_doc_count: z.number().int().nonnegative().optional(),
});
function intervalMillisKeys() {
  return Object.keys(intervalMillis) as (keyof typeof intervalMillis)[];
}

function checkAggregations(
  aggs: Record<string, unknown>,
  duration: number,
  depth = 0,
): number {
  let cost = 0;
  for (const [name, raw] of Object.entries(aggs)) {
    field.parse(name);
    const { aggs: children, ...ops } = z
      .record(z.string(), z.unknown())
      .parse(raw);
    const op = Object.keys(ops)[0];
    if (!op || Object.keys(ops).length !== 1)
      throw new AnalyticsQueryError("Specify one aggregation operation");
    if (metrics.has(op)) {
      if (children !== undefined)
        throw new AnalyticsQueryError(
          "Metrics cannot contain sub-aggregations",
        );
      if (op === "percentiles")
        metric
          .extend({
            percents: z
              .array(z.number().min(0).max(100))
              .min(1)
              .max(10)
              .optional(),
          })
          .parse(ops[op]);
      else metric.parse(ops[op]);
      cost++;
      continue;
    }
    if (depth >= 3) throw new AnalyticsQueryError("Too many bucket levels");
    let count: number;
    if (op === "terms") count = terms.parse(ops[op]).size ?? 10;
    else if (op === "date_histogram") {
      const h = histogram.parse(ops[op]);
      const interval = h.calendar_interval ?? h.fixed_interval;
      if (!interval || (h.calendar_interval && h.fixed_interval))
        throw new AnalyticsQueryError("Specify one histogram interval");
      count = 2 + Math.ceil(duration / intervalMillis[interval]);
    } else
      throw new AnalyticsQueryError(
        "Use terms, date_histogram or numeric metric aggregations",
      );
    cost +=
      count *
      (1 +
        (children === undefined
          ? 0
          : checkAggregations(
              z.record(z.string(), z.unknown()).parse(children),
              duration,
              depth + 1,
            )));
  }
  if (cost > 2000)
    throw new AnalyticsQueryError(
      "Reduce bucket sizes or use a coarser time interval (budget 2000)",
    );
  return cost;
}

const dates = z.strictObject({
  gt: z.iso.datetime({ offset: true }).optional(),
  gte: z.iso.datetime({ offset: true }).optional(),
  lt: z.iso.datetime({ offset: true }).optional(),
  lte: z.iso.datetime({ offset: true }).optional(),
});
function timeWindow(query: unknown, context: DashboardContext) {
  const q = query as {
    range?: Record<string, unknown>;
    bool?: { filter?: unknown; must?: unknown };
  };
  const clauses = [q, q.bool?.filter, q.bool?.must].flat() as (
    | typeof q
    | undefined
  )[];
  const explicit = clauses.find((c) => c?.range?.["@timestamp"])?.range?.[
    "@timestamp"
  ];
  const now = Date.now();
  const bounds = dates.parse(
    explicit ?? {
      gte:
        context.timeRange?.start ?? new Date(now - 7 * 86400000).toISOString(),
      lte: context.timeRange?.end ?? new Date(now).toISOString(),
    },
  );
  const start = bounds.gte ?? bounds.gt,
    end = bounds.lte ?? bounds.lt;
  if (!start || !end || Date.parse(start) >= Date.parse(end))
    throw new AnalyticsQueryError(
      "Use a complete, increasing ISO timestamp range",
    );
  return {
    bounds,
    duration: Date.parse(end) - Date.parse(start),
    explicit: !!explicit,
  };
}

const measurements = [
  "id",
  "type",
  "service",
  "study.subject",
  "domain",
  "url",
  "@timestamp",
  "started_at",
  "aborted_at",
  "client.uuid",
  "client.label",
  "client.tags",
  // Include a few key metrics for quick overview:
  // video
  "statistic_values.p1203_overall_mos",
  "statistic_values.initial_loading_delay",
  "statistic_values.number_of_stalling_events",
  // website
  "statistic_values.first_contentful_paint",
  "statistic_values.largest_contentful_paint",
  "statistic_values.interaction_to_next_paint",
  "statistic_values.cumulative_layout_shift",
  // speedtest (browser-based, direct attributes)
  "download",
  "upload",
  "ping",
  // network: ookla speedtest (CLI-based, in statistic_values)
  "statistic_values.download.bandwidth",
  "statistic_values.upload.bandwidth",
  "statistic_values.ping.latency",
  "statistic_values.ping.jitter",
  "statistic_values.isp",
  // network: icmp ping
  "statistic_values.avg_rtt",
  "statistic_values.min_rtt",
  "statistic_values.max_rtt",
  "statistic_values.packets_transmitted",
  "statistic_values.packets_received",
  "statistic_values.packets_lost",
  // network: dns
  "statistic_values.avg_query_time",
  // common network
  "technology",
];
const anomalies = [
  // identity / lifecycle
  "anomaly_id",
  "rule_id",
  "status",
  "severity",
  "first_seen_at",
  "last_seen_at",
  "occurrence_count",
  "resolved_at",
  "@timestamp",
  // classification
  "source",
  "detection_pass",
  "detection_type",
  "detection_method",
  "diagnostic_category",
  "diagnostic_confidence",
  "deviation_direction",
  // subject / metric
  "measurement_type",
  "statistic_name",
  "subject",
  "domain",
  "hostname",
  "metric_value",
  "baseline_value",
  "threshold_value",
  "deviation_score",
  "sample_count",
  "explanation",
  // probe enrichment (absent on fleet/client-analytics events)
  "client_uuid",
  "client_label",
  "client_tags",
  "isp_name",
  "asn",
  "country",
  "city",
];
const families = new Set([
  "web",
  "video",
  "network",
  "speedtest",
  "conferencing",
  "gaming",
]);

// A search option can be supplied alongside body or within it. Never guess
// which value the caller intended when the two disagree.
function option<T>(name: string, outer: T | undefined, inner: T | undefined) {
  if (outer !== undefined && inner !== undefined && outer !== inner)
    throw new AnalyticsQueryError(
      `Conflicting ${name}. Specify it once outside body.`,
    );
  return outer ?? inner;
}

export function boundedSearch(
  params: Pick<
    z.infer<typeof bodySchema>,
    "size" | "source_only" | "index_scope"
  > & { body: unknown },
  anomaly: boolean,
  context: DashboardContext,
) {
  if (JSON.stringify(params).length > 32768)
    throw new AnalyticsQueryError("Search input exceeds 32 KiB");
  let input = params.body;
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      throw new AnalyticsQueryError("Supply a valid JSON query object");
    }
  }
  const b = bodySchema.parse(input);
  const requestedSize = option("size", params.size, b.size);
  const scope = option("index_scope", params.index_scope, b.index_scope);
  const sourceOnly = option("source_only", params.source_only, b.source_only);
  if (anomaly && scope !== undefined)
    throw new AnalyticsQueryError("index_scope is only valid for measurements");
  const fields = anomaly ? anomalies : measurements;
  if (
    Array.isArray(b._source) &&
    b._source.some(
      (name) =>
        !fields.includes(name) &&
        (anomaly || !name.startsWith("statistic_values.")),
    )
  )
    throw new AnalyticsQueryError(
      "Use summary fields or fetch a specific record by ID for complete data",
    );

  if (b.aggs && b.aggregations)
    throw new AnalyticsQueryError("Use a single aggs object");
  const aggs = b.aggs ?? b.aggregations;
  const q = b.query ?? { match_all: {} };
  const ids =
    "terms" in q ? q.terms[anomaly ? "anomaly_id.keyword" : "id"] : undefined;
  if (ids && (ids.length > 10 || aggs))
    throw new AnalyticsQueryError(
      "Batch lookups accept 1 to 10 IDs and no aggregations",
    );
  if (
    ids &&
    ids.some((id) =>
      anomaly ? typeof id !== "string" || !id : !/^\d+$/.test(String(id)),
    )
  )
    throw new AnalyticsQueryError(
      "Use numeric measurement IDs or public anomaly IDs",
    );
  const filters: unknown[] = [q];
  if (!ids) {
    const window = timeWindow(q, context);
    if (!window.explicit)
      filters.push({ range: { "@timestamp": window.bounds } });
    if (aggs) checkAggregations(aggs, window.duration);
  }
  const selection = context.filters;
  for (const [fieldName, values] of [
    [
      anomaly ? "client_label.keyword" : "client.label.keyword",
      selection?.clients,
    ],
    [
      anomaly ? "client_uuid.keyword" : "client.uuid.keyword",
      selection?.clientUuids,
    ],
    [anomaly ? "client_tags.keyword" : "client.tags.keyword", selection?.tags],
    [
      anomaly ? "subject.keyword" : "study.subject.keyword",
      selection?.subjects,
    ],
  ] as const) {
    if (values?.length)
      filters.push({
        terms: {
          [fieldName]: z.array(z.string().max(1024)).max(100).parse(values),
        },
      });
  }
  const family = context.measurementType;
  const selected = family && families.has(family) ? family : undefined;
  if (anomaly && selected)
    filters.push({
      term: {
        "measurement_type.keyword":
          selected[0]!.toUpperCase() + selected.slice(1) + "Measurement",
      },
    });
  if (!anomaly && selected && scope && scope !== selected)
    throw new AnalyticsQueryError(
      "Use the measurement family selected on the current page or omit index_scope",
    );
  const familyScope = scope ?? selected;
  const size = ids?.length ?? requestedSize ?? (aggs ? 0 : 10);
  return {
    ...(!anomaly && familyScope ? { index_scope: familyScope } : {}),
    ...(!aggs && sourceOnly ? { source_only: true } : {}),
    body: {
      query: { bool: { filter: filters } },
      size,
      track_total_hits: true,
      ...(aggs ? { aggs } : {}),
      ...(size
        ? {
            sort: b.sort ?? [{ "@timestamp": "desc" }],
            _source: b._source === true ? fields : (b._source ?? fields),
          }
        : {}),
    },
  };
}
