import { z } from "zod";
import {
  AnalyticsQueryError,
  boundedSearch,
  type DashboardContext,
} from "./bounded-search.js";
import {
  createDocumentation,
  readDescription,
  readSchema,
  searchDescription,
  searchSchema,
} from "./documentation.js";

export {
  AnalyticsQueryError,
  type DashboardContext,
} from "./bounded-search.js";

const search = {
  body: z
    .union([z.record(z.string(), z.unknown()), z.string().min(2)])
    .describe(
      "Elasticsearch Query DSL object (preferred) or JSON string. Use .keyword for exact text matching.",
    ),
  source_only: z.boolean().optional(),
  size: z.number().int().nonnegative().optional(),
  from: z.number().int().nonnegative().optional(),
  search_after: z.array(z.unknown()).optional(),
};
const scope = z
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
const scroll = z
  .string()
  .regex(/^\d+[smh]$/)
  .optional()
  .describe("Optional Elasticsearch scroll timeout such as 1m");

export type AnalyticsRequest =
  | { operation: "get_measurement"; id: string }
  | { operation: "get_anomaly"; anomaly_id: string }
  | {
      operation: "search_measurements" | "search_anomalies";
      params: Record<string, unknown>;
    };

export const analyticsGuidance = `Use search tools with Elasticsearch DSL for counts, lists and aggregations. Use size 0 with aggs for statistics. Use exact .keyword terms for text, and UTC ranges on @timestamp. Measurements nest client.uuid, client.label and study.subject. Anomaly fields are flat (client_uuid, client_label, subject, statistic_name, status, severity). For an anomaly ID fetch the event first. Carry its client, subject and first_seen_at through last_seen_at into the measurement search. Omit index_scope unless the family is known. Keep filters on retry. Do not infer a cause from correlation alone.`;

function read<const N extends string, S extends z.ZodRawShape>(
  name: N,
  description: string,
  schema: S,
  execute: (input: z.infer<z.ZodObject<S>>) => Promise<unknown>,
) {
  const inputSchema = z.strictObject(schema);
  return {
    name,
    description,
    schema,
    inputSchema,
    readOnly: true as const,
    handler: async (input: unknown) => execute(inputSchema.parse(input)),
  };
}

export function createDocumentationTools(docs = createDocumentation()) {
  return {
    surfmeter_search_docs: read(
      "surfmeter_search_docs",
      searchDescription,
      searchSchema.shape,
      docs.search,
    ),
    surfmeter_read_docs: read(
      "surfmeter_read_docs",
      readDescription,
      readSchema.shape,
      docs.read,
    ),
  };
}

/** Dashboard limits are the default. The public CLI retains its full management API contract. */
export function createAnalyticsTools(
  request: (call: AnalyticsRequest) => Promise<unknown>,
  context: DashboardContext | "management" = {},
) {
  const management = context === "management";
  const options = management
    ? search
    : {
        body: search.body,
        size: z.number().int().min(0).max(100).optional(),
        source_only: search.source_only,
      };
  const limits = management
    ? ""
    : " Use query, aggs, sort, size and _source. Max 100 hits, 10 IDs, 100 terms buckets per level. No scripts, scroll or pagination. Page filters and default time range apply automatically. Use a single terms query for batch IDs.";
  async function dispatch(call: AnalyticsRequest) {
    const result = await request(call);
    if (
      !management &&
      Buffer.byteLength(JSON.stringify(result) ?? "") > 256 * 1024
    )
      throw new AnalyticsQueryError(
        "Result exceeds 256 KiB. Request fewer fields or rows.",
      );
    return result;
  }
  function run(
    operation: "search_measurements" | "search_anomalies",
    params: Record<string, unknown>,
  ) {
    return dispatch({
      operation,
      params:
        context === "management"
          ? params
          : boundedSearch(params, operation === "search_anomalies", context),
    });
  }
  return {
    surfmeter_search_measurements: read(
      "surfmeter_search_measurements",
      "Search and aggregate measurement documents with Elasticsearch Query DSL. Prefer filters and aggregations server-side; use .keyword for exact text fields. Common fields: @timestamp, type (WebMeasurement, VideoMeasurement, ...), client.uuid, client.label, client.tags, client.type, study.subject, domain, statistic_values.initial_loading_delay (seconds)." +
        limits,
      { ...options, index_scope: scope, ...(management ? { scroll } : {}) },
      (params) => run("search_measurements", params),
    ),
    surfmeter_get_measurement: read(
      "surfmeter_get_measurement",
      "Get one measurement by its numeric id field, supplied as a string. For multiple IDs use surfmeter_search_measurements with a terms query on id.",
      { id: z.string().regex(/^\d+$/) },
      ({ id }) => dispatch({ operation: "get_measurement", id }),
    ),
    surfmeter_search_anomalies: read(
      "surfmeter_search_anomalies",
      "Search and aggregate anomaly episode documents with Elasticsearch Query DSL. Use .keyword for exact text fields. Common fields: @timestamp, first_seen_at, last_seen_at, resolved_at, status, severity, measurement_type, statistic_name, subject, client_uuid, client_label, client_tags, isp_name, country." +
        limits,
      options,
      (params) => run("search_anomalies", params),
    ),
    surfmeter_get_anomaly: read(
      "surfmeter_get_anomaly",
      "Get one anomaly event by its public anomaly_id. For multiple events use surfmeter_search_anomalies with a terms query on anomaly_id.keyword.",
      {
        anomaly_id: z
          .string()
          .min(1)
          .max(1024)
          .refine((v) => v !== "." && v !== ".."),
      },
      ({ anomaly_id }) => dispatch({ operation: "get_anomaly", anomaly_id }),
    ),
  };
}
