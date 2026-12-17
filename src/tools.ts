import type {
  McpServer,
  ToolCallback,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type {
  ShapeOutput,
  ZodRawShapeCompat,
} from "@modelcontextprotocol/sdk/server/zod-compat.js";

import {
  createDocumentation,
  searchSchema,
  readSchema,
  searchDescription,
  readDescription,
} from "./documentation.js";
import { SurfmeterClient } from "./client.js";
import type { ToolMode } from "./config.js";
import { errorResult, successResult } from "./result.js";

type ToolArguments<S extends ZodRawShapeCompat> = ShapeOutput<S>;

type ActionCategory = "read" | "write" | "destructive";

interface ToolOptions<S extends ZodRawShapeCompat> {
  description: string;
  destructive?: boolean;
  handler: (args: ToolArguments<S>) => Promise<unknown> | unknown;
  /** Repeated calls with the same arguments have no further effect. Defaults to readOnly. */
  idempotent?: boolean;
  /** Also return object results as structuredContent; only for shapes this server builds. */
  structured?: boolean;
  name: string;
  readOnly: boolean;
  schema: S;
}

interface ActiveToolOptions<S extends ZodRawShapeCompat>
  extends ToolOptions<S> {
  meta?: Record<string, unknown>;
  /** Whether the tool reaches the Surfmeter server. Defaults to true. */
  openWorld?: boolean;
  outputSchema?: ZodRawShapeCompat;
}

interface ActionDefinition {
  category: ActionCategory;
  description: string;
  handler: (args: Record<string, unknown>) => Promise<unknown> | unknown;
  name: string;
  schema: ZodRawShapeCompat;
}

interface ToolRegistry {
  catalog: Map<string, ActionDefinition>;
  mode: ToolMode;
}

const registries = new WeakMap<McpServer, ToolRegistry>();

/** Catalog actions that are also advertised as tools in catalog mode. */
const promotedActions = new Set([
  "surfmeter_search_docs",
  "surfmeter_read_docs",
  "surfmeter_search_measurements",
  "surfmeter_search_anomalies",
  "surfmeter_update_client",
]);

/**
 * Tools that hosts with deferred tool loading should load upfront. Claude
 * Code reads _meta["anthropic/alwaysLoad"]; keep each set at five or fewer.
 */
const alwaysLoadTools: Record<ToolMode, ReadonlySet<string>> = {
  catalog: new Set([
    "surfmeter_search_actions",
    "surfmeter_execute_read_action",
    "surfmeter_get_clients",
    "surfmeter_search_measurements",
  ]),
  direct: new Set([
    "surfmeter_list_clients",
    "surfmeter_search_measurements",
    "surfmeter_search_anomalies",
    "surfmeter_list_fleet_health",
  ]),
};

function registry(server: McpServer): ToolRegistry {
  const value = registries.get(server);
  if (!value) {
    throw new Error("Surfmeter tool registry was not initialized");
  }
  return value;
}

/**
 * Repeat numeric ranges and defaults in each parameter's description. Some
 * hosts, Codex among them, show the model a function signature without the
 * JSON Schema constraints, so the model would otherwise learn a limit only
 * from a validation error.
 */
function describeConstraints<S extends ZodRawShapeCompat>(shape: S): S {
  return Object.fromEntries(
    Object.entries(shape).map(([key, field]) => {
      const zodField = field as z.ZodType;
      const json = z.toJSONSchema(zodField, {
        io: "input",
        unrepresentable: "any",
      }) as Record<string, unknown>;
      const hints: string[] = [];
      const { minimum, maximum } = json;
      if (typeof maximum === "number") {
        hints.push(
          typeof minimum === "number"
            ? `${minimum} to ${maximum}`
            : `at most ${maximum}`,
        );
      } else if (typeof minimum === "number" && minimum > 0) {
        hints.push(`at least ${minimum}`);
      }
      if (["string", "number", "boolean"].includes(typeof json.default)) {
        hints.push(`default ${String(json.default)}`);
      }
      if (hints.length === 0) {
        return [key, field];
      }
      const description = zodField.description;
      const hint = hints.join(", ");
      return [
        key,
        zodField.describe(
          description === undefined
            ? `${hint[0]?.toUpperCase()}${hint.slice(1)}`
            : `${description} (${hint})`,
        ),
      ];
    }),
  ) as S;
}

function registerActive<S extends ZodRawShapeCompat>(
  server: McpServer,
  options: ActiveToolOptions<S>,
): void {
  const callback = async (args: ToolArguments<S>) => {
    try {
      return successResult(
        await options.handler(args as ToolArguments<S>),
        options.structured ?? options.outputSchema !== undefined,
      );
    } catch (error) {
      return errorResult(error);
    }
  };

  const meta = {
    ...(alwaysLoadTools[registry(server).mode].has(options.name)
      ? { "anthropic/alwaysLoad": true }
      : {}),
    ...options.meta,
  };

  server.registerTool(
    options.name,
    {
      description: options.description,
      inputSchema: describeConstraints(options.schema),
      ...(options.outputSchema === undefined
        ? {}
        : { outputSchema: options.outputSchema }),
      annotations: {
        readOnlyHint: options.readOnly,
        destructiveHint: options.destructive ?? false,
        idempotentHint: options.idempotent ?? options.readOnly,
        openWorldHint: options.openWorld ?? true,
      },
      ...(Object.keys(meta).length === 0 ? {} : { _meta: meta }),
    },
    callback as unknown as ToolCallback<S>,
  );
}

function register<S extends ZodRawShapeCompat>(
  server: McpServer,
  options: ToolOptions<S>,
): void {
  const { catalog, mode } = registry(server);

  catalog.set(options.name, {
    category: options.readOnly
      ? "read"
      : options.destructive
        ? "destructive"
        : "write",
    description: options.description,
    handler: options.handler as (
      args: Record<string, unknown>,
    ) => Promise<unknown> | unknown,
    name: options.name,
    schema: options.schema,
  });

  if (mode === "direct" || promotedActions.has(options.name)) {
    registerActive(server, options);
  }
}

const id = z
  .union([z.string().min(1), z.number().int().nonnegative()])
  .describe("Rails numeric ID or UUID, where the endpoint supports UUIDs");
const numericId = z.number().int().positive();
const nullableString = z.string().nullable().optional();
const role = z.enum(["org_admin", "admin", "editor", "viewer"]);
const keyKind = z.enum(["export", "client_analytics", "client_admin"]);
const clientPageLimit = z.number().int().min(1).max(25).default(20);
const clientPageOffset = z.number().int().nonnegative().default(0);
const clientSortFields = [
  "id",
  "label",
  "created_at",
  "updated_at",
  "last_seen_at",
  "last_measurement_at",
] as const;
const clientListOptions = {
  sort: z
    .enum(clientSortFields)
    .optional()
    .describe(
      "Sort the whole list before paging, for example created_at for the newest clients; empty values sort last. Unsorted lists keep the server's order, which is not chronological",
    ),
  order: z.enum(["asc", "desc"]).default("desc"),
  fields: z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe(
      "Return only these top-level client fields, such as id, uuid, label, type, tags, created_at, last_seen_at, offline; id is always included. Full records are large because they embed the registration key and delivered configs",
    ),
};
const fleetHealthState = z.enum(["healthy", "warning", "critical", "unknown"]);
const systemStatusLimit = z.number().int().min(1).max(100).default(20);
const jsonObject = z.record(z.string(), z.unknown());
const licenseStart = z
  .string()
  .optional()
  .describe(
    "ISO 8601 time; usage is grouped by calendar month (UTC), so use the first of a month. Omitted, the range starts at the first billable activity",
  );
const licenseExtended = z
  .boolean()
  .default(true)
  .describe(
    "Include license units, the billing figure, with per-subject and per-registration-key breakdowns; false returns only unique client counts",
  );
const licenseEnd = z
  .string()
  .optional()
  .describe(
    "ISO 8601 time within the last month to include. Omitted, the range ends with the current month",
  );
const searchBody = z
  .union([jsonObject, z.string().min(2)])
  .describe(
    "Elasticsearch Query DSL object (preferred) or JSON string. Use .keyword for exact text matching.",
  );
const searchOptions = {
  body: searchBody,
  source_only: z.boolean().optional(),
  size: z.number().int().nonnegative().optional(),
  from: z.number().int().nonnegative().optional(),
  search_after: z.array(z.unknown()).optional(),
};
const notificationConfig = z
  .object({
    anomaly_events: z.boolean().optional(),
    client_offline: z.boolean().optional(),
    client_degraded: z.boolean().optional(),
    study_execution_failures: z.boolean().optional(),
    anomaly_events_frequency: z.enum(["immediate", "digest"]).optional(),
    anomaly_events_digest_hours: z.number().int().min(1).max(168).optional(),
    anomaly_events_digest_interval_unit: z
      .enum(["hour", "day", "week"])
      .optional(),
    anomaly_events_digest_interval_count: z
      .number()
      .int()
      .min(1)
      .max(168)
      .optional(),
    anomaly_events_digest_at_time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    anomaly_events_digest_day_of_week: z
      .number()
      .int()
      .min(1)
      .max(7)
      .optional(),
  })
  .optional();

async function data(
  client: SurfmeterClient,
  request: Parameters<SurfmeterClient["request"]>[0],
): Promise<unknown> {
  return (await client.request(request)).data;
}

interface ClientListOptions {
  fields?: string[] | undefined;
  order?: "asc" | "desc" | undefined;
  sort?: (typeof clientSortFields)[number] | undefined;
}

function compareValues(left: unknown, right: unknown): number {
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  return String(left).localeCompare(String(right));
}

function sortRecords(
  records: unknown[],
  key: string,
  order: "asc" | "desc",
): unknown[] {
  const value = (record: unknown) =>
    typeof record === "object" && record !== null
      ? (record as Record<string, unknown>)[key]
      : undefined;
  const present = records.filter((record) => value(record) != null);
  const missing = records.filter((record) => value(record) == null);
  present.sort((left, right) => {
    const result = compareValues(value(left), value(right));
    return order === "asc" ? result : -result;
  });
  return [...present, ...missing];
}

function pickFields(records: unknown[], fields: string[]): unknown[] {
  const keys = new Set(["id", ...fields]);
  return records.map((record) =>
    typeof record === "object" && record !== null
      ? Object.fromEntries(
          Object.entries(record).filter(([key]) => keys.has(key)),
        )
      : record,
  );
}

async function clientPage(
  client: SurfmeterClient,
  offset: number,
  limit: number,
  options: ClientListOptions = {},
): Promise<unknown> {
  const response = await data(client, { path: "clients" });
  if (
    typeof response !== "object" ||
    response === null ||
    !("clients" in response) ||
    !Array.isArray(response.clients)
  ) {
    throw new Error(
      "Unexpected Surfmeter clients response: expected a clients array",
    );
  }

  const ordered =
    options.sort === undefined
      ? response.clients
      : sortRecords(response.clients, options.sort, options.order ?? "desc");
  const page = ordered.slice(offset, offset + limit);
  const clients =
    options.fields === undefined ? page : pickFields(page, options.fields);
  const total = response.clients.length;
  const nextOffset =
    offset + clients.length < total ? offset + clients.length : null;

  return {
    ...response,
    clients,
    pagination: {
      offset,
      limit,
      returned: clients.length,
      total,
      has_more: nextOffset !== null,
      next_offset: nextOffset,
    },
  };
}

async function fleetHealthPage(
  client: SurfmeterClient,
  offset: number,
  limit: number,
  state?: z.infer<typeof fleetHealthState>,
): Promise<unknown> {
  const response = await data(client, { path: "fleet_health" });
  if (
    typeof response !== "object" ||
    response === null ||
    !("client_health_states" in response) ||
    !Array.isArray(response.client_health_states)
  ) {
    throw new Error(
      "Unexpected Surfmeter fleet-health response: expected a client_health_states array",
    );
  }

  const allStates = response.client_health_states;
  const stateCounts: Record<string, number> = {
    healthy: 0,
    warning: 0,
    critical: 0,
    unknown: 0,
  };
  for (const entry of allStates) {
    const entryState =
      typeof entry === "object" && entry !== null && "state" in entry
        ? String(entry.state)
        : "unknown";
    stateCounts[entryState] = (stateCounts[entryState] ?? 0) + 1;
  }
  const matchingStates =
    state === undefined
      ? allStates
      : allStates.filter(
          (entry) =>
            typeof entry === "object" &&
            entry !== null &&
            "state" in entry &&
            entry.state === state,
        );
  const page = matchingStates.slice(offset, offset + limit);
  const nextOffset =
    offset + page.length < matchingStates.length ? offset + page.length : null;

  return {
    ...response,
    client_health_states: page,
    state_counts: stateCounts,
    pagination: {
      offset,
      limit,
      returned: page.length,
      total: matchingStates.length,
      unfiltered_total: allStates.length,
      has_more: nextOffset !== null,
      next_offset: nextOffset,
    },
  };
}

/** Split CSV text into records, keeping line breaks inside quoted fields. */
export function splitCsvRecords(text: string): string[] {
  const records: string[] = [];
  let start = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      quoted = !quoted;
    } else if (character === "\n" && !quoted) {
      records.push(text.slice(start, index).replace(/\r$/, ""));
      start = index + 1;
    }
  }
  if (start < text.length) {
    records.push(text.slice(start).replace(/\r$/, ""));
  }
  return records.filter((record) => record.length > 0);
}

function csvPage(response: unknown, offset: number, limit: number): unknown {
  if (typeof response !== "string") {
    return response;
  }

  const [header, ...rows] = splitCsvRecords(response);
  const page = rows.slice(offset, offset + limit);
  const nextOffset =
    offset + page.length < rows.length ? offset + page.length : null;

  return {
    csv: [header ?? "", ...page].join("\n"),
    pagination: {
      offset,
      limit,
      returned: page.length,
      total: rows.length,
      has_more: nextOffset !== null,
      next_offset: nextOffset,
    },
  };
}

function withoutEventSamples(response: unknown): unknown {
  if (
    typeof response !== "object" ||
    response === null ||
    !("event_types" in response) ||
    !Array.isArray(response.event_types)
  ) {
    return response;
  }
  return {
    ...response,
    event_types: response.event_types.map((entry: unknown) => {
      if (typeof entry !== "object" || entry === null) {
        return entry;
      }
      const { sample: _sample, ...rest } = entry as Record<string, unknown>;
      return rest;
    }),
  };
}

function apiKeyPath(kind: z.infer<typeof keyKind>): string {
  return `${kind}_api_keys`;
}

export function registerSurfmeterTools(
  server: McpServer,
  client: SurfmeterClient,
  mode: ToolMode = "catalog",
): void {
  const catalog = new Map<string, ActionDefinition>();
  registries.set(server, { catalog, mode });
  const docs = createDocumentation();
  register(server, {
    name: "surfmeter_search_docs",
    description: searchDescription,
    schema: searchSchema.shape,
    readOnly: true,
    handler: docs.search,
  });
  register(server, {
    name: "surfmeter_read_docs",
    description: readDescription,
    schema: readSchema.shape,
    readOnly: true,
    handler: docs.read,
  });

  register(server, {
    name: "surfmeter_get_version",
    description: "Get the Surfmeter server version.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "version" }),
  });
  register(server, {
    name: "surfmeter_get_measurement_options",
    description:
      "Get allowed measurement types and subjects for capability configuration.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "measurement_options" }),
  });
  register(server, {
    name: "surfmeter_get_license_usage",
    description:
      "Get monthly license usage, one entry per calendar month, with license units (the billing figure), unique clients, and per-subject and per-registration-key breakdowns. Without start_time and end_time it covers every month since the first activity.",
    schema: {
      start_time: licenseStart,
      end_time: licenseEnd,
      extended: licenseExtended,
      registration_key_id: numericId.optional(),
    },
    readOnly: true,
    handler: (args) => data(client, { path: "license_usage", query: args }),
  });
  register(server, {
    name: "surfmeter_export_license_usage_csv",
    description:
      "Export license usage per month, client UUID, client tags, and subject as CSV. Without start_time and end_time it covers every month. Returns one page of rows (default 200) with the header repeated on every page. A single page is incomplete whenever pagination.has_more is true: follow pagination.next_offset until null before summing or reporting totals, or use surfmeter_get_license_usage for aggregated totals.",
    schema: {
      start_time: licenseStart,
      end_time: licenseEnd,
      offset: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(1000).default(200),
    },
    readOnly: true,
    structured: true,
    handler: async ({ offset, limit, ...query }) =>
      csvPage(
        await data(client, { path: "license_usage/export", query }),
        offset,
        limit,
      ),
  });
  register(server, {
    name: "surfmeter_list_software_downloads",
    description:
      "List the organization's downloadable software: Surfmeter Lab, Automator releases per platform, and configuration archives.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "software/downloads" }),
  });

  register(server, {
    name: "surfmeter_list_clients",
    description:
      "List a bounded page of owned and shared Surfmeter clients visible to the current API key. Use sort and order for questions such as the newest or most recently seen clients, and fields to keep records small. Follow pagination.next_offset until null to read every client.",
    schema: {
      offset: clientPageOffset,
      limit: clientPageLimit,
      ...clientListOptions,
    },
    readOnly: true,
    structured: true,
    handler: ({ offset, limit, ...options }) =>
      clientPage(client, offset, limit, options),
  });
  register(server, {
    name: "surfmeter_get_client",
    description: "Get one Surfmeter client by numeric ID or UUID.",
    schema: { id },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `clients/${id}` }),
  });
  register(server, {
    name: "surfmeter_check_client_label",
    description:
      "Check whether a client label is available. Optionally exclude the client currently being edited.",
    schema: { label: z.string(), exclude_id: id.optional() },
    readOnly: true,
    handler: (args) =>
      data(client, {
        path: "clients/check_label_availability",
        query: args,
      }),
  });
  register(server, {
    name: "surfmeter_update_client",
    description:
      "Update an owned client's labels, tags, or client-group assignments. Shared clients are read-only.",
    schema: {
      id,
      label: nullableString,
      extra_label: nullableString,
      tags: z.array(z.string()).nullable().optional(),
      client_group_ids: z.array(numericId).optional(),
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, { method: "PUT", path: `clients/${id}`, body }),
  });
  register(server, {
    name: "surfmeter_assign_client_configs",
    description:
      "Assign an owned Automator v2 client's measurement config, schedule config, service credentials, or client-specific config overrides, or switch server config delivery on or off.",
    schema: {
      id,
      config_managed: z
        .boolean()
        .optional()
        .describe(
          "Whether the server delivers configs to this Automator v2 client",
        ),
      public_config_id: numericId
        .nullable()
        .optional()
        .describe(
          "Measurement config to assign; null falls back to the template or default",
        ),
      automator_config_id: numericId
        .nullable()
        .optional()
        .describe(
          "Schedule config to assign; null falls back to the template or default",
        ),
      local_public_config: jsonObject
        .nullable()
        .optional()
        .describe(
          "Client-specific overrides of the measurement config; null clears them",
        ),
      local_automator_config: jsonObject
        .nullable()
        .optional()
        .describe(
          "Client-specific overrides of the schedule config; null clears them",
        ),
      service_credential_ids: z
        .array(numericId)
        .optional()
        .describe("Service credentials this client receives"),
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, { method: "PUT", path: `clients/${id}`, body }),
  });
  for (const action of ["disable", "mute", "unmute"] as const) {
    register(server, {
      name: `surfmeter_${action}_client`,
      description:
        action === "disable"
          ? "Manually disable an owned Surfmeter client. This interrupts that probe and is not automatically reversible through this API."
          : `${action === "mute" ? "Mute" : "Unmute"} anomaly detection for an owned client.`,
      schema: { id },
      readOnly: false,
      destructive: action === "disable",
      handler: ({ id }) =>
        data(client, { method: "POST", path: `clients/${id}/${action}` }),
    });
  }
  register(server, {
    name: "surfmeter_update_client_notification_preferences",
    description:
      "Partially update anomaly, offline, or system-health notification mutes for an owned client. Shared clients are read-only.",
    schema: {
      id,
      anomalies_muted: z.boolean().optional(),
      offline_notifications_muted: z.boolean().optional(),
      system_health_notifications_muted: z.boolean().optional(),
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, {
        method: "PATCH",
        path: `clients/${id}/notification_preferences`,
        body,
      }),
  });

  register(server, {
    name: "surfmeter_list_fleet_health",
    description:
      "List a bounded page of client fleet-health evaluations. state_counts always gives the number of clients in each state across the whole fleet, so a summary needs one call with limit 1. Optionally filter by healthy, warning, critical, or unknown state before pagination. Entries marked stale have not reported system status within stale_after_minutes.",
    schema: {
      state: fleetHealthState.optional(),
      offset: clientPageOffset,
      limit: clientPageLimit,
    },
    readOnly: true,
    structured: true,
    handler: ({ state, offset, limit }) =>
      fleetHealthPage(client, offset, limit, state),
  });
  register(server, {
    name: "surfmeter_list_client_system_status_records",
    description:
      "List recent CPU, memory, disk, and connection status records for one visible client, newest first.",
    schema: {
      client_id: numericId,
      start_time: z.string().optional(),
      end_time: z.string().optional(),
      limit: systemStatusLimit,
    },
    readOnly: true,
    handler: ({ client_id, ...query }) =>
      data(client, {
        path: `clients/${client_id}/system_status_records`,
        query,
      }),
  });

  register(server, {
    name: "surfmeter_list_client_groups",
    description: "List client groups and their assigned clients.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "client_groups" }),
  });
  register(server, {
    name: "surfmeter_get_client_group",
    description: "Get one client group.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `client_groups/${id}` }),
  });
  register(server, {
    name: "surfmeter_create_client_group",
    description: "Create a client group.",
    schema: { name: z.string().min(1), description: nullableString },
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "client_groups", body }),
  });
  register(server, {
    name: "surfmeter_update_client_group",
    description:
      "Update a client group's name, description, or complete client membership.",
    schema: {
      id: numericId,
      name: z.string().min(1).optional(),
      description: nullableString,
      client_ids: z.array(numericId).optional(),
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, { method: "PUT", path: `client_groups/${id}`, body }),
  });
  register(server, {
    name: "surfmeter_delete_client_group",
    description: "Permanently delete a client group.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id }) =>
      data(client, { method: "DELETE", path: `client_groups/${id}` }),
  });
  register(server, {
    name: "surfmeter_assign_client_group_configs",
    description:
      "Assign a measurement config, a schedule config, or both to every owned client in a client group. Returns assigned and skipped clients with reasons.",
    schema: {
      id: numericId,
      public_config_id: numericId.optional(),
      automator_config_id: numericId.optional(),
    },
    readOnly: false,
    handler: ({ id, ...body }) =>
      data(client, {
        method: "POST",
        path: `client_groups/${id}/assign_configs`,
        body,
      }),
  });

  register(server, {
    name: "surfmeter_list_isp_contracts",
    description: "List ISP contracts assigned to one client.",
    schema: { client_id: id },
    readOnly: true,
    handler: ({ client_id }) =>
      data(client, { path: `clients/${client_id}/isp_contracts` }),
  });
  const ispContractFields = {
    isp_id: numericId,
    name: z.string().min(1),
    download_speed: z.number().int().nonnegative().nullable().optional(),
    upload_speed: z.number().int().nonnegative().nullable().optional(),
    connection_type: nullableString,
    monthly_price: z.number().nonnegative().nullable().optional(),
    currency: nullableString,
    assumed_tariff: nullableString,
    valid_from: nullableString,
    valid_until: nullableString,
  };
  register(server, {
    name: "surfmeter_create_isp_contract",
    description: "Create an ISP contract for a client.",
    schema: { client_id: id, ...ispContractFields },
    readOnly: false,
    handler: ({ client_id, ...isp_contract }) =>
      data(client, {
        method: "POST",
        path: `clients/${client_id}/isp_contracts`,
        body: { isp_contract },
      }),
  });
  register(server, {
    name: "surfmeter_update_isp_contract",
    description: "Replace the editable details of a client's ISP contract.",
    schema: {
      client_id: id,
      id: numericId,
      ...ispContractFields,
    },
    readOnly: false,
    idempotent: true,
    handler: ({ client_id, id, ...isp_contract }) =>
      data(client, {
        method: "PUT",
        path: `clients/${client_id}/isp_contracts/${id}`,
        body: { isp_contract },
      }),
  });
  register(server, {
    name: "surfmeter_delete_isp_contract",
    description: "Permanently remove an ISP contract from a client.",
    schema: { client_id: id, id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ client_id, id }) =>
      data(client, {
        method: "DELETE",
        path: `clients/${client_id}/isp_contracts/${id}`,
      }),
  });

  register(server, {
    name: "surfmeter_list_isps",
    description:
      "List or search ISPs. Name search returns at most 20 compact results.",
    schema: {
      name: z.string().optional(),
      country: z.string().length(2).optional(),
      type: z.enum(["FixedIsp", "MobileIsp"]).optional(),
      verified: z.boolean().optional(),
    },
    readOnly: true,
    handler: (args) => data(client, { path: "isps", query: args }),
  });
  register(server, {
    name: "surfmeter_get_isp",
    description: "Get one ISP and its detailed metadata.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `isps/${id}` }),
  });
  const ispFields = {
    name: z.string().min(1),
    country: z.string().length(2),
    type: z.enum(["FixedIsp", "MobileIsp"]),
    is_vpn: z.boolean().nullable().optional(),
  };
  register(server, {
    name: "surfmeter_create_isp",
    description: "Create a verified ISP record.",
    schema: ispFields,
    readOnly: false,
    handler: (isp) =>
      data(client, { method: "POST", path: "isps", body: { isp } }),
  });
  register(server, {
    name: "surfmeter_update_isp",
    description: "Update an ISP record.",
    schema: {
      id: numericId,
      name: ispFields.name.optional(),
      country: ispFields.country.optional(),
      type: ispFields.type.optional(),
      is_vpn: ispFields.is_vpn,
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...isp }) =>
      data(client, { method: "PUT", path: `isps/${id}`, body: { isp } }),
  });
  register(server, {
    name: "surfmeter_merge_isp",
    description:
      "Permanently merge the loser ISP into the target ISP, repoint all references, and delete the loser.",
    schema: { id: numericId, target_id: numericId },
    readOnly: false,
    destructive: true,
    handler: ({ id, target_id }) =>
      data(client, {
        method: "POST",
        path: `isps/${id}/merge_into`,
        body: { target_id },
      }),
  });
  register(server, {
    name: "surfmeter_delete_isp",
    description: "Permanently delete an ISP that is safe to remove.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id }) => data(client, { method: "DELETE", path: `isps/${id}` }),
  });

  register(server, {
    name: "surfmeter_list_users",
    description:
      "List visible dashboard users in the current organization. Requires org_admin.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "client_admin_users" }),
  });
  register(server, {
    name: "surfmeter_get_user",
    description:
      "Get a dashboard user profile. Users can read themselves; org_admin can read peers.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `client_admin_users/${id}` }),
  });
  register(server, {
    name: "surfmeter_create_user",
    description:
      "Create a dashboard user. Requires org_admin. notify_user optionally sends account email.",
    schema: {
      email: z.email(),
      username: z.string().min(1),
      role,
      first_name: nullableString,
      last_name: nullableString,
      notify_user: z.boolean().optional(),
      notification_config: notificationConfig,
    },
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "client_admin_users", body }),
  });
  register(server, {
    name: "surfmeter_update_user",
    description:
      "Update a dashboard user. Only org_admin can change another user's role.",
    schema: {
      id: numericId,
      first_name: nullableString,
      last_name: nullableString,
      role: role.optional(),
      ai_usage_accepted: z.boolean().nullable().optional(),
      ai_custom_prompt: nullableString,
      notification_config: notificationConfig,
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, {
        method: "PUT",
        path: `client_admin_users/${id}`,
        body,
      }),
  });
  register(server, {
    name: "surfmeter_request_user_email_change",
    description: "Start the verified email-change flow for a dashboard user.",
    schema: { id: numericId, email: z.email() },
    readOnly: false,
    handler: ({ id, email }) =>
      data(client, {
        method: "POST",
        path: `client_admin_users/${id}/email_change`,
        body: { email },
      }),
  });
  register(server, {
    name: "surfmeter_cancel_user_email_change",
    description: "Cancel a dashboard user's pending email change.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    handler: ({ id }) =>
      data(client, {
        method: "DELETE",
        path: `client_admin_users/${id}/email_change`,
      }),
  });
  register(server, {
    name: "surfmeter_delete_user",
    description:
      "Permanently delete a dashboard user. Requires org_admin and cannot target the current user.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id }) =>
      data(client, {
        method: "DELETE",
        path: `client_admin_users/${id}`,
      }),
  });

  register(server, {
    name: "surfmeter_list_api_keys",
    description:
      "List API keys of one kind: export, client analytics, or client admin.",
    schema: { kind: keyKind },
    readOnly: true,
    handler: ({ kind }) => data(client, { path: apiKeyPath(kind) }),
  });
  register(server, {
    name: "surfmeter_get_api_key",
    description:
      "Get metadata for one API key. Secret key material is only returned at creation time.",
    schema: { kind: keyKind, id: numericId },
    readOnly: true,
    handler: ({ kind, id }) =>
      data(client, { path: `${apiKeyPath(kind)}/${id}` }),
  });
  register(server, {
    name: "surfmeter_create_api_key",
    description:
      "Create an API key. The returned secret is shown once; handle it as sensitive data. effective_role only applies to client_admin keys; organization_wide only to export keys, which are otherwise personal.",
    schema: {
      kind: keyKind,
      name: z.string().min(1).optional(),
      valid_until: z.string().optional(),
      effective_role: role.optional(),
      organization_wide: z.boolean().optional(),
    },
    readOnly: false,
    handler: ({ kind, ...body }) =>
      data(client, { method: "POST", path: apiKeyPath(kind), body }),
  });
  register(server, {
    name: "surfmeter_revoke_api_key",
    description: "Permanently revoke an API key.",
    schema: { kind: keyKind, id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ kind, id }) =>
      data(client, {
        method: "DELETE",
        path: `${apiKeyPath(kind)}/${id}`,
      }),
  });

  const registrationKeyFields = {
    comment: nullableString.describe("Free-text note shown in the key list"),
    valid_until: nullableString.describe(
      "ISO 8601 expiry time; the server defaults to 100 years",
    ),
    num_registrations_left: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe("Remaining client registrations; -1 means unlimited"),
    capability_id: numericId
      .nullable()
      .optional()
      .describe(
        "Capability that registered clients receive, from surfmeter_list_capabilities",
      ),
    usage_limit_days: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .optional()
      .describe(
        "Days each registered client may measure after registering; 0 or null means no limit",
      ),
    testing: z
      .boolean()
      .nullable()
      .optional()
      .describe("Mark the key as a test key"),
    allowed_client_types: z
      .array(z.string())
      .optional()
      .describe("Client types that may register; empty allows all"),
  };
  register(server, {
    name: "surfmeter_list_registration_keys",
    description: "List client registration keys and their usage.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "registration_keys" }),
  });
  register(server, {
    name: "surfmeter_get_registration_key",
    description: "Get one client registration key.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `registration_keys/${id}` }),
  });
  register(server, {
    name: "surfmeter_create_registration_key",
    description:
      "Create a client registration key. The secret registration value is returned by the API.",
    schema: registrationKeyFields,
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "registration_keys", body }),
  });
  register(server, {
    name: "surfmeter_update_registration_key",
    description: "Update a client registration key's limits and metadata.",
    schema: { id: numericId, ...registrationKeyFields },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, {
        method: "PUT",
        path: `registration_keys/${id}`,
        body,
      }),
  });
  register(server, {
    name: "surfmeter_delete_registration_key",
    description: "Permanently revoke a client registration key.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id }) =>
      data(client, {
        method: "DELETE",
        path: `registration_keys/${id}`,
      }),
  });

  const capabilityFields = {
    name: z.string().min(1),
    comment: nullableString,
    allowed_measurement_types: z.array(z.string()).optional(),
    allowed_measurement_subjects: z.array(z.string()).optional(),
    forbidden_measurement_types: z.array(z.string()).optional(),
    forbidden_measurement_subjects: z.array(z.string()).optional(),
  };
  register(server, {
    name: "surfmeter_list_capabilities",
    description: "List capability profiles and registration-key counts.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "capabilities" }),
  });
  register(server, {
    name: "surfmeter_get_capability",
    description:
      "Get one capability profile and its associated registration keys.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `capabilities/${id}` }),
  });
  register(server, {
    name: "surfmeter_create_capability",
    description:
      "Create a capability profile controlling permitted measurement types and subjects.",
    schema: capabilityFields,
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "capabilities", body }),
  });
  register(server, {
    name: "surfmeter_update_capability",
    description: "Update a capability profile.",
    schema: {
      id: numericId,
      name: capabilityFields.name.optional(),
      comment: capabilityFields.comment,
      allowed_measurement_types: capabilityFields.allowed_measurement_types,
      allowed_measurement_subjects:
        capabilityFields.allowed_measurement_subjects,
      forbidden_measurement_types: capabilityFields.forbidden_measurement_types,
      forbidden_measurement_subjects:
        capabilityFields.forbidden_measurement_subjects,
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, { method: "PUT", path: `capabilities/${id}`, body }),
  });
  register(server, {
    name: "surfmeter_delete_capability",
    description:
      "Permanently delete a capability profile. The API rejects unsafe deletion when dependencies prevent it.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id }) =>
      data(client, { method: "DELETE", path: `capabilities/${id}` }),
  });

  register(server, {
    name: "surfmeter_search_measurements",
    description:
      "Search and aggregate measurement documents with Elasticsearch Query DSL. Prefer filters and aggregations server-side; use .keyword for exact text fields. Common fields: @timestamp, type (WebMeasurement, VideoMeasurement, ...), client.uuid, client.label, client.tags, client.type, study.subject, domain, statistic_values.initial_loading_delay (seconds).",
    schema: {
      ...searchOptions,
      index_scope: z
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
          "Limit the search to one measurement index family. Omitted, the search covers every measurement family but not error_events, which holds player errors of client-analytics sessions",
        ),
      scroll: z
        .string()
        .regex(/^\d+[smh]$/)
        .optional()
        .describe("Optional Elasticsearch scroll timeout such as 1m"),
    },
    readOnly: true,
    handler: (body) =>
      data(client, { method: "POST", path: "measurements/search", body }),
  });
  register(server, {
    name: "surfmeter_get_measurement",
    description:
      "Get one measurement by its numeric id field, supplied as a string. For multiple IDs use surfmeter_search_measurements with a terms query on id.",
    schema: { id: z.string().min(1) },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `measurements/${id}` }),
  });
  register(server, {
    name: "surfmeter_get_p1203_report",
    description:
      "Get ITU-T P.1203 input data using the parent video measurement's numeric id field, not video_measurement_id.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) =>
      data(client, { path: `measurements/${id}/p1203_client_report` }),
  });
  register(server, {
    name: "surfmeter_get_network_performance_report",
    description:
      "Get a network performance report using the parent web measurement's numeric id field, not web_measurement_id.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) =>
      data(client, {
        path: `measurements/${id}/network_performance_report`,
      }),
  });
  register(server, {
    name: "surfmeter_get_lightweight_video_player_performance_report",
    description:
      "Get request outcomes, retries, failures, timing, throughput, and byte ranges using the parent measurement's numeric id field, not video_measurement_id.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) =>
      data(client, {
        path: `measurements/${id}/lightweight_video_player_performance_report`,
      }),
  });
  register(server, {
    name: "surfmeter_list_measurement_client_reports",
    description:
      "List the raw client reports of a measurement of any type, such as traceroute, ping, speedtest, or player reports, using the parent measurement's numeric id field. Optionally filter by comma-separated report type or data_type.",
    schema: {
      id: numericId,
      type: z
        .string()
        .optional()
        .describe(
          "Comma-separated client report types, e.g. TracerouteClientReport",
        ),
      data_type: z.string().optional().describe("Comma-separated data types"),
    },
    readOnly: true,
    handler: ({ id, ...query }) =>
      data(client, { path: `measurements/${id}/client_reports`, query }),
  });
  register(server, {
    name: "surfmeter_get_traceroute_ip_details",
    description:
      "Look up the AS number, network owner, and location of the public hops of a traceroute network measurement, using its parent measurement's numeric id field.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) =>
      data(client, { path: `measurements/${id}/traceroute_ip_details` }),
  });

  register(server, {
    name: "surfmeter_search_anomalies",
    description:
      "Search and aggregate anomaly episode documents with Elasticsearch Query DSL. Use .keyword for exact text fields. Common fields: @timestamp, first_seen_at, last_seen_at, resolved_at, status, severity, measurement_type, statistic_name, subject, client_uuid, client_label, client_tags, isp_name, country.",
    schema: searchOptions,
    readOnly: true,
    handler: (body) =>
      data(client, { method: "POST", path: "anomaly_events/search", body }),
  });
  register(server, {
    name: "surfmeter_get_anomaly",
    description:
      "Get one anomaly event by its public anomaly_id. For multiple events use surfmeter_search_anomalies with a terms query on anomaly_id.keyword.",
    schema: { anomaly_id: z.string().min(1) },
    readOnly: true,
    handler: ({ anomaly_id }) =>
      data(client, {
        path: `anomaly_events/${encodeURIComponent(anomaly_id)}`,
      }),
  });
  register(server, {
    name: "surfmeter_resolve_anomalies",
    description:
      "Resolve up to 500 anomaly episodes by Elasticsearch document ID. Already-resolved and unknown IDs are harmless no-ops.",
    schema: { anomaly_ids: z.array(z.string().min(1)).min(1).max(500) },
    readOnly: false,
    idempotent: true,
    handler: (body) =>
      data(client, {
        method: "PATCH",
        path: "anomaly_events/resolve",
        body,
      }),
  });

  const anomalyScope = z.object({
    subject: z.string().optional(),
    measurement_type: z.string().optional(),
    metric: z.string().optional(),
    detection_pass: z
      .enum(["spike", "shift", "inter_client", "data_quality"])
      .optional(),
  });
  const anomalyLevel = z.enum([
    "way_more",
    "more",
    "normal",
    "fewer",
    "much_fewer",
    "off",
  ]);
  register(server, {
    name: "surfmeter_list_anomaly_overrides",
    description: "List all anomaly-detection tuning overrides.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "anomaly_detection_overrides" }),
  });
  register(server, {
    name: "surfmeter_get_anomaly_override",
    description: "Get one anomaly-detection tuning override.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) =>
      data(client, { path: `anomaly_detection_overrides/${id}` }),
  });
  register(server, {
    name: "surfmeter_get_anomaly_override_dimensions",
    description:
      "Get valid measurement types, subjects, metrics, detection passes, and tuning levels for authoring overrides.",
    schema: {},
    readOnly: true,
    handler: () =>
      data(client, { path: "anomaly_detection_overrides/dimensions" }),
  });
  register(server, {
    name: "surfmeter_create_anomaly_override",
    description: "Create a manual anomaly-detection tuning override.",
    schema: { scope: anomalyScope, level: anomalyLevel },
    readOnly: false,
    handler: (body) =>
      data(client, {
        method: "POST",
        path: "anomaly_detection_overrides",
        body,
      }),
  });
  register(server, {
    name: "surfmeter_update_anomaly_override",
    description:
      "Change an anomaly override's level. Scope changes require delete and recreate.",
    schema: { id: numericId, level: anomalyLevel },
    readOnly: false,
    idempotent: true,
    handler: ({ id, level }) =>
      data(client, {
        method: "PUT",
        path: `anomaly_detection_overrides/${id}`,
        body: { level },
      }),
  });
  register(server, {
    name: "surfmeter_submit_anomaly_feedback",
    description:
      "Apply thumbs-style feedback to an anomaly scope, stepping alert sensitivity up or down.",
    schema: {
      scope: anomalyScope,
      direction: z.enum(["up", "down"]),
      source_anomaly_id: z.string().nullable().optional(),
    },
    readOnly: false,
    handler: (body) =>
      data(client, {
        method: "POST",
        path: "anomaly_detection_overrides/feedback",
        body,
      }),
  });
  register(server, {
    name: "surfmeter_delete_anomaly_override",
    description: "Permanently delete one anomaly-detection override.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id }) =>
      data(client, {
        method: "DELETE",
        path: `anomaly_detection_overrides/${id}`,
      }),
  });
  register(server, {
    name: "surfmeter_delete_anomaly_overrides",
    description:
      "Permanently delete selected anomaly overrides, or all overrides when ids is omitted or empty.",
    schema: { ids: z.array(numericId).optional() },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: (body) =>
      data(client, {
        method: "DELETE",
        path: "anomaly_detection_overrides",
        body,
      }),
  });

  register(server, {
    name: "surfmeter_get_settings",
    description:
      "Get organization settings such as AI system prompt, offline threshold, health staleness window, and detection switches.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "data_owner/settings" }),
  });
  register(server, {
    name: "surfmeter_update_settings",
    description:
      "Update organization settings. A null offline threshold or stale window clears the override and restores the server default.",
    schema: {
      ai_system_prompt: z.string().nullable().optional(),
      offline_threshold_minutes: z
        .number()
        .int()
        .positive()
        .nullable()
        .optional(),
      client_offline_detection_enabled: z.boolean().optional(),
      client_degraded_detection_enabled: z.boolean().optional(),
      study_failure_detection_enabled: z.boolean().optional(),
      health_stale_after_minutes: z
        .number()
        .int()
        .positive()
        .nullable()
        .optional()
        .describe(
          "Minutes without system status before fleet health marks a client stale; null restores the default",
        ),
    },
    readOnly: false,
    idempotent: true,
    handler: (body) =>
      data(client, { method: "PUT", path: "data_owner/settings", body }),
  });
  register(server, {
    name: "surfmeter_get_anomaly_config",
    description:
      "Get organization-wide anomaly detection status and sensitivity.",
    schema: {},
    readOnly: true,
    handler: () =>
      data(client, { path: "data_owner/anomaly_detection_config" }),
  });
  register(server, {
    name: "surfmeter_update_anomaly_config",
    description:
      "Set organization-wide anomaly sensitivity to low, medium, or high.",
    schema: { sensitivity: z.enum(["low", "medium", "high"]) },
    readOnly: false,
    idempotent: true,
    handler: (body) =>
      data(client, {
        method: "PUT",
        path: "data_owner/anomaly_detection_config",
        body,
      }),
  });
  const degradedDetectionThreshold = z
    .number()
    .int()
    .min(1)
    .max(100)
    .nullable()
    .optional();
  const degradedDetectionConfig = {
    cpu_warning_percent: degradedDetectionThreshold,
    cpu_critical_percent: degradedDetectionThreshold,
    memory_warning_percent: degradedDetectionThreshold,
    memory_critical_percent: degradedDetectionThreshold,
    disk_warning_percent: degradedDetectionThreshold,
    disk_critical_percent: degradedDetectionThreshold,
    cpu_detection_enabled: z.boolean().optional(),
    memory_detection_enabled: z.boolean().optional(),
    disk_detection_enabled: z.boolean().optional(),
  };
  register(server, {
    name: "surfmeter_get_degraded_detection_config",
    description:
      "Get organization overrides, effective values, and server defaults for CPU, memory, and disk health thresholds.",
    schema: {},
    readOnly: true,
    handler: () =>
      data(client, { path: "data_owner/degraded_detection_config" }),
  });
  register(server, {
    name: "surfmeter_update_degraded_detection_config",
    description:
      "Partially update organization CPU, memory, and disk warning or critical percentages, or switch health detection per metric on or off. Null restores a server default; warning must remain below critical.",
    schema: degradedDetectionConfig,
    readOnly: false,
    idempotent: true,
    handler: (body) =>
      data(client, {
        method: "PUT",
        path: "data_owner/degraded_detection_config",
        body,
      }),
  });
  register(server, {
    name: "surfmeter_get_kpi_thresholds",
    description:
      "Get the organization's overrides of the dashboard KPI grading thresholds per metric.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "data_owner/kpi_thresholds" }),
  });
  register(server, {
    name: "surfmeter_update_kpi_thresholds",
    description:
      "Replace the organization's whole KPI grading threshold override map. Read the current map first and send it complete; an empty object removes all overrides. Requires org_admin.",
    schema: { kpi_threshold_overrides: jsonObject },
    readOnly: false,
    idempotent: true,
    handler: (body) =>
      data(client, {
        method: "PUT",
        path: "data_owner/kpi_thresholds",
        body,
      }),
  });

  register(server, {
    name: "surfmeter_get_ai_status",
    description:
      "Check whether Surfmeter's built-in AI assistant is enabled for the organization.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "ai_assistant/status" }),
  });
  register(server, {
    name: "surfmeter_get_ai_usage",
    description:
      "Get the organization's Surfmeter AI usage summary. Requires org_admin.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "ai_assistant/usage" }),
  });
  register(server, {
    name: "surfmeter_explain_measurement",
    description:
      "Ask Surfmeter's built-in AI assistant to explain a supplied measurement. May consume AI quota; force=true bypasses cached output.",
    schema: {
      measurement: jsonObject,
      force: z.boolean().optional(),
      user_timezone: z.string().optional(),
    },
    readOnly: false,
    handler: (body) =>
      data(client, {
        method: "POST",
        path: "ai_assistant/explain",
        body,
      }),
  });
  register(server, {
    name: "surfmeter_explain_anomaly",
    description:
      "Ask Surfmeter's built-in AI assistant to explain a supplied anomaly. May consume AI quota; force=true bypasses cached output.",
    schema: {
      anomaly: jsonObject,
      force: z.boolean().optional(),
      user_timezone: z.string().optional(),
    },
    readOnly: false,
    handler: (body) =>
      data(client, {
        method: "POST",
        path: "ai_assistant/explain_anomaly",
        body,
      }),
  });
  register(server, {
    name: "surfmeter_ai_chat",
    description:
      "Send a conversation to Surfmeter's built-in context-aware AI assistant. May consume AI quota.",
    schema: {
      messages: z.array(z.unknown()).min(1),
      context: jsonObject.optional(),
    },
    readOnly: false,
    handler: (body) =>
      data(client, {
        method: "POST",
        path: "ai_assistant/chat",
        body,
      }),
  });

  registerWebhookActions(server, client);
  registerConfigurationActions(server, client);
  if (mode === "catalog") {
    registerCatalogTools(server, client, catalog);
  }
}

const webhookFilters = z
  .object({
    min_severity: z.enum(["warning", "critical"]).optional(),
    client_tags: z.array(z.string()).optional(),
    measurement_types: z.array(z.string()).optional(),
    health_metrics: z.array(z.string()).optional(),
  })
  .optional();
const webhookFormatOptions = z
  .object({
    mention_channel: z.boolean().optional(),
    mention_users: z.array(z.string()).optional(),
    mention_groups: z.array(z.string()).optional(),
  })
  .optional()
  .describe("Mention options; Slack only");
const webhookFields = {
  name: z.string().min(1),
  description: nullableString,
  url: z.url().describe("Public HTTPS endpoint that receives the events"),
  enabled: z.boolean().optional(),
  payload_format: z.enum(["standard", "slack", "microsoft_teams"]).optional(),
  event_types: z
    .array(z.string())
    .min(1)
    .describe("Event types from surfmeter_list_webhook_event_types"),
  filters: webhookFilters,
  format_options: webhookFormatOptions,
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe("Extra HTTP headers sent with each delivery"),
};

function registerWebhookActions(
  server: McpServer,
  client: SurfmeterClient,
): void {
  register(server, {
    name: "surfmeter_list_webhook_event_types",
    description:
      "List the outgoing webhook event types, such as anomaly, client offline, health, and study failure events, with their groups, descriptions, and filters, plus the filter values that webhooks accept.",
    schema: {
      include_samples: z
        .boolean()
        .default(false)
        .describe(
          "Include each event type's sample payload; these make the result about ten times larger",
        ),
    },
    readOnly: true,
    handler: async ({ include_samples }) =>
      include_samples
        ? data(client, { path: "webhooks/event_types" })
        : withoutEventSamples(
            await data(client, { path: "webhooks/event_types" }),
          ),
  });
  register(server, {
    name: "surfmeter_list_webhooks",
    description:
      "List outgoing webhook endpoints, including Slack and Microsoft Teams notifications. enabled is the user's setting; active is false when the server auto-disabled the endpoint after repeated failures (see auto_disabled_reason). Requires admin.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "webhooks" }),
  });
  register(server, {
    name: "surfmeter_get_webhook",
    description: "Get one outgoing webhook endpoint.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `webhooks/${id}` }),
  });
  register(server, {
    name: "surfmeter_create_webhook",
    description:
      "Create an outgoing webhook endpoint, or a Slack or Microsoft Teams notification. The signing secret is returned once; handle it as sensitive data.",
    schema: webhookFields,
    readOnly: false,
    handler: (body) => data(client, { method: "POST", path: "webhooks", body }),
  });
  register(server, {
    name: "surfmeter_update_webhook",
    description:
      "Update an outgoing webhook endpoint's URL, events, filters, format, headers, or enabled state.",
    schema: {
      id: numericId,
      name: webhookFields.name.optional(),
      description: webhookFields.description,
      url: webhookFields.url.optional(),
      enabled: webhookFields.enabled,
      payload_format: webhookFields.payload_format,
      event_types: webhookFields.event_types.optional(),
      filters: webhookFields.filters,
      format_options: webhookFields.format_options,
      headers: webhookFields.headers,
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, { method: "PUT", path: `webhooks/${id}`, body }),
  });
  register(server, {
    name: "surfmeter_delete_webhook",
    description:
      "Permanently delete an outgoing webhook endpoint and its delivery log.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id }) =>
      data(client, { method: "DELETE", path: `webhooks/${id}` }),
  });
  register(server, {
    name: "surfmeter_test_webhook",
    description:
      "Send a webhook.test event to an endpoint now and return the delivery outcome.",
    schema: { id: numericId },
    readOnly: false,
    handler: ({ id }) =>
      data(client, { method: "POST", path: `webhooks/${id}/test` }),
  });
  register(server, {
    name: "surfmeter_enable_webhook",
    description:
      "Re-enable a webhook endpoint that was disabled by hand or by repeated delivery failures.",
    schema: { id: numericId },
    readOnly: false,
    handler: ({ id }) =>
      data(client, { method: "POST", path: `webhooks/${id}/enable` }),
  });
  register(server, {
    name: "surfmeter_rotate_webhook_secret",
    description:
      "Replace a webhook endpoint's signing secret. The old secret stops working at once, so the receiver fails signature checks until it gets the new one, which is returned once.",
    schema: { id: numericId },
    readOnly: false,
    destructive: true,
    handler: ({ id }) =>
      data(client, { method: "POST", path: `webhooks/${id}/rotate_secret` }),
  });
  register(server, {
    name: "surfmeter_list_webhook_deliveries",
    description:
      "List a page of a webhook endpoint's deliveries, newest first, optionally filtered by status, event type, or ISO 8601 time range.",
    schema: {
      webhook_id: numericId,
      status: z
        .enum(["pending", "succeeded", "failed", "exhausted", "cancelled"])
        .optional(),
      event_type: z.string().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      page: z.number().int().positive().optional(),
      per_page: z.number().int().min(1).max(100).optional(),
    },
    readOnly: true,
    handler: ({ webhook_id, ...query }) =>
      data(client, { path: `webhooks/${webhook_id}/deliveries`, query }),
  });
  register(server, {
    name: "surfmeter_get_webhook_delivery",
    description:
      "Get one webhook delivery with its payload, attempts, and response.",
    schema: { webhook_id: numericId, id: numericId },
    readOnly: true,
    handler: ({ webhook_id, id }) =>
      data(client, { path: `webhooks/${webhook_id}/deliveries/${id}` }),
  });
  register(server, {
    name: "surfmeter_redeliver_webhook_delivery",
    description:
      "Queue a fresh delivery of an earlier webhook event with the same event ID.",
    schema: { webhook_id: numericId, id: numericId },
    readOnly: false,
    handler: ({ webhook_id, id }) =>
      data(client, {
        method: "POST",
        path: `webhooks/${webhook_id}/deliveries/${id}/redeliver`,
      }),
  });
}

const previewVersion = z
  .enum(["draft", "published"])
  .optional()
  .describe("Version to preview; defaults to published");
const previewClientId = numericId
  .optional()
  .describe("Owned client whose composed config to preview");
const forceDelete = z
  .boolean()
  .optional()
  .describe("Also delete a config that is published");
const isDefault = z
  .boolean()
  .optional()
  .describe("Make this the default for clients without an assignment");
const templateFields = {
  template: z
    .boolean()
    .optional()
    .describe("Assign automatically to clients whose tags match"),
  template_priority: z.number().int().optional(),
  template_client_tags: z.array(z.string()).optional(),
};
const scheduleContent = {
  study_schedules: z
    .array(jsonObject)
    .optional()
    .describe("studySchedules entries of automatorConfig.json"),
  global_schedule_settings: jsonObject.optional(),
  global_update_settings: jsonObject.optional(),
  updates: jsonObject.optional(),
};
const studyCredential = z
  .object({ username: z.string(), password: z.string().optional() })
  .optional()
  .describe(
    "Service login for this study; a blank password keeps the stored one",
  );

function registerConfigurationActions(
  server: McpServer,
  client: SurfmeterClient,
): void {
  register(server, {
    name: "surfmeter_list_config_presets",
    description:
      "List ready-made probe configuration presets with their studies, intensities, and estimated data volume per day.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "config_presets" }),
  });
  register(server, {
    name: "surfmeter_apply_config_preset",
    description:
      "Create a measurement config and a schedule config from a preset. publish_as_default=true publishes both as the defaults that every unassigned Automator client receives.",
    schema: {
      key: z.string().min(1),
      intensity: z.enum(["normal", "light"]).optional(),
      name: z.string().optional(),
      publish_as_default: z.boolean().optional(),
    },
    readOnly: false,
    handler: ({ key, ...body }) =>
      data(client, {
        method: "POST",
        path: `config_presets/${encodeURIComponent(key)}/apply`,
        body,
      }),
  });

  register(server, {
    name: "surfmeter_list_study_descriptions",
    description:
      "List study descriptions, the versioned definitions of one probe study (type, subject, URL, parameters), optionally filtered by study_type or subject.",
    schema: {
      study_type: z.string().optional(),
      subject: z.string().optional(),
    },
    readOnly: true,
    handler: (query) => data(client, { path: "study_descriptions", query }),
  });
  register(server, {
    name: "surfmeter_get_study_description",
    description:
      "Get one study description with its latest version and the measurement configs that use it.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `study_descriptions/${id}` }),
  });
  register(server, {
    name: "surfmeter_create_study_description",
    description:
      "Create a study description. data is one study object of publicConfig.json and is validated against its schema.",
    schema: {
      name: z.string().min(1),
      data: jsonObject,
      uses_credentials: z.boolean().optional(),
      credential: studyCredential,
    },
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "study_descriptions", body }),
  });
  register(server, {
    name: "surfmeter_update_study_description",
    description:
      "Rename a study description, or save new study data or credentials as a new version. Measurement configs keep using their pinned version until updated.",
    schema: {
      id: numericId,
      name: z.string().min(1).optional(),
      data: jsonObject.optional(),
      uses_credentials: z.boolean().optional(),
      credential: studyCredential,
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, { method: "PUT", path: `study_descriptions/${id}`, body }),
  });
  register(server, {
    name: "surfmeter_delete_study_description",
    description:
      "Permanently delete a study description. Refused while measurement config versions reference it.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id }) =>
      data(client, { method: "DELETE", path: `study_descriptions/${id}` }),
  });

  register(server, {
    name: "surfmeter_list_service_credentials",
    description:
      "List service credentials, the video and conferencing service logins that measurement configs pass to probes. Passwords are never returned.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "service_credentials" }),
  });
  register(server, {
    name: "surfmeter_get_service_credential",
    description: "Get one service credential without its password.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `service_credentials/${id}` }),
  });
  register(server, {
    name: "surfmeter_create_service_credential",
    description: "Create a video or conferencing service login for probes.",
    schema: {
      name: z.string().min(1),
      service: z.string().min(1),
      username: z.string().optional(),
      password: z.string().optional(),
    },
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "service_credentials", body }),
  });
  register(server, {
    name: "surfmeter_update_service_credential",
    description:
      "Update a service credential. Omit or blank the password to keep the stored one.",
    schema: {
      id: numericId,
      name: z.string().min(1).optional(),
      service: z.string().min(1).optional(),
      username: z.string().optional(),
      password: z.string().optional(),
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, { method: "PUT", path: `service_credentials/${id}`, body }),
  });
  register(server, {
    name: "surfmeter_delete_service_credential",
    description:
      "Permanently delete a service credential. Probes stop receiving that login.",
    schema: { id: numericId },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id }) =>
      data(client, { method: "DELETE", path: `service_credentials/${id}` }),
  });

  register(server, {
    name: "surfmeter_list_measurement_configs",
    description:
      "List measurement configs (public configs): which studies Automator probes run, with draft and published revisions.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "public_configs" }),
  });
  register(server, {
    name: "surfmeter_get_measurement_config",
    description:
      "Get one measurement config with its studies, versions, and warnings.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `public_configs/${id}` }),
  });
  register(server, {
    name: "surfmeter_preview_measurement_config",
    description:
      "Render the publicConfig.json a measurement config produces, optionally as one client would receive it. Credentials are masked.",
    schema: {
      id: numericId,
      version: previewVersion,
      client_id: previewClientId,
    },
    readOnly: true,
    handler: ({ id, ...query }) =>
      data(client, { path: `public_configs/${id}/preview`, query }),
  });
  register(server, {
    name: "surfmeter_create_measurement_config",
    description:
      "Create a measurement config. study_description_version_ids lists the study description versions, in order, that form its first draft.",
    schema: {
      name: z.string().min(1),
      description: nullableString,
      is_default: isDefault,
      study_description_version_ids: z.array(numericId).optional(),
    },
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "public_configs", body }),
  });
  register(server, {
    name: "surfmeter_import_measurement_config",
    description:
      "Import a publicConfig.json document as a new unpublished measurement config draft, creating its study descriptions.",
    schema: { name: z.string().min(1), document: jsonObject },
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "public_configs/import", body }),
  });
  register(server, {
    name: "surfmeter_update_measurement_config",
    description:
      "Update a measurement config's name, description, or default flag, or replace its draft study list. Refused if schedule configs still use a removed study.",
    schema: {
      id: numericId,
      name: z.string().min(1).optional(),
      description: nullableString,
      is_default: isDefault,
      study_description_version_ids: z.array(numericId).optional(),
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, { method: "PUT", path: `public_configs/${id}`, body }),
  });
  register(server, {
    name: "surfmeter_publish_measurement_config",
    description:
      "Publish a measurement config's draft so assigned probes receive it. Roll back to undo.",
    schema: { id: numericId },
    readOnly: false,
    handler: ({ id }) =>
      data(client, { method: "POST", path: `public_configs/${id}/publish` }),
  });
  register(server, {
    name: "surfmeter_rollback_measurement_config",
    description:
      "Publish an earlier version of a measurement config again so assigned probes receive it.",
    schema: { id: numericId, version_id: numericId },
    readOnly: false,
    handler: ({ id, ...body }) =>
      data(client, {
        method: "POST",
        path: `public_configs/${id}/rollback`,
        body,
      }),
  });
  register(server, {
    name: "surfmeter_duplicate_measurement_config",
    description:
      "Copy a measurement config into a new unpublished, non-default config.",
    schema: { id: numericId },
    readOnly: false,
    handler: ({ id }) =>
      data(client, { method: "POST", path: `public_configs/${id}/duplicate` }),
  });
  register(server, {
    name: "surfmeter_delete_measurement_config",
    description:
      "Permanently delete a measurement config and its versions. Refused while clients or schedule configs use it; force=true is needed if it is published.",
    schema: { id: numericId, force: forceDelete },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id, force }) =>
      data(client, {
        method: "DELETE",
        path: `public_configs/${id}`,
        query: { force },
      }),
  });

  register(server, {
    name: "surfmeter_list_schedule_configs",
    description:
      "List schedule configs (automator configs): when and how Automator probes run the studies of their measurement config.",
    schema: {},
    readOnly: true,
    handler: () => data(client, { path: "automator_configs" }),
  });
  register(server, {
    name: "surfmeter_get_schedule_config",
    description:
      "Get one schedule config with its study schedules, template settings, versions, and warnings.",
    schema: { id: numericId },
    readOnly: true,
    handler: ({ id }) => data(client, { path: `automator_configs/${id}` }),
  });
  register(server, {
    name: "surfmeter_preview_schedule_config",
    description:
      "Render the automatorConfig.json a schedule config produces, optionally as one client would receive it. Update passwords are masked.",
    schema: {
      id: numericId,
      version: previewVersion,
      client_id: previewClientId,
      format_version: z
        .union([z.literal(1), z.literal(2)])
        .optional()
        .describe("Config format; 2 for Automator v2, the default"),
    },
    readOnly: true,
    handler: ({ id, ...query }) =>
      data(client, { path: `automator_configs/${id}/preview`, query }),
  });
  register(server, {
    name: "surfmeter_preview_schedule_config_template_matches",
    description:
      "Show which clients would switch schedule config if this config's template settings were saved as given. Changes nothing.",
    schema: { id: numericId, ...templateFields },
    readOnly: true,
    handler: ({ id, ...body }) =>
      data(client, {
        method: "POST",
        path: `automator_configs/${id}/template_matches`,
        body,
      }),
  });
  register(server, {
    name: "surfmeter_create_schedule_config",
    description:
      "Create a schedule config for a measurement config. Schedules may only name studies of that measurement config.",
    schema: {
      name: z.string().min(1),
      description: nullableString,
      public_config_id: numericId,
      is_default: isDefault,
      ...templateFields,
      ...scheduleContent,
    },
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "automator_configs", body }),
  });
  register(server, {
    name: "surfmeter_import_schedule_config",
    description:
      "Import an automatorConfig.json document as a new unpublished schedule config draft for a measurement config.",
    schema: {
      name: z.string().min(1),
      document: jsonObject,
      public_config_id: numericId
        .optional()
        .describe(
          "Measurement config to pair with; omitted picks the one that has all scheduled studies",
        ),
    },
    readOnly: false,
    handler: (body) =>
      data(client, { method: "POST", path: "automator_configs/import", body }),
  });
  register(server, {
    name: "surfmeter_update_schedule_config",
    description:
      "Update a schedule config's metadata, template settings, measurement config, or draft schedules. Content changes create a new draft.",
    schema: {
      id: numericId,
      name: z.string().min(1).optional(),
      description: nullableString,
      public_config_id: numericId.optional(),
      is_default: isDefault,
      ...templateFields,
      ...scheduleContent,
    },
    readOnly: false,
    idempotent: true,
    handler: ({ id, ...body }) =>
      data(client, { method: "PUT", path: `automator_configs/${id}`, body }),
  });
  register(server, {
    name: "surfmeter_publish_schedule_config",
    description:
      "Publish a schedule config's draft so assigned probes receive it. Its studies must be published in the measurement config. Roll back to undo.",
    schema: { id: numericId },
    readOnly: false,
    handler: ({ id }) =>
      data(client, { method: "POST", path: `automator_configs/${id}/publish` }),
  });
  register(server, {
    name: "surfmeter_rollback_schedule_config",
    description:
      "Publish an earlier version of a schedule config again so assigned probes receive it.",
    schema: { id: numericId, version_id: numericId },
    readOnly: false,
    handler: ({ id, ...body }) =>
      data(client, {
        method: "POST",
        path: `automator_configs/${id}/rollback`,
        body,
      }),
  });
  register(server, {
    name: "surfmeter_duplicate_schedule_config",
    description:
      "Copy a schedule config into a new unpublished, non-default config.",
    schema: { id: numericId },
    readOnly: false,
    handler: ({ id }) =>
      data(client, {
        method: "POST",
        path: `automator_configs/${id}/duplicate`,
      }),
  });
  register(server, {
    name: "surfmeter_delete_schedule_config",
    description:
      "Permanently delete a schedule config and its versions. Refused while clients use it; force=true is needed if it is published.",
    schema: { id: numericId, force: forceDelete },
    readOnly: false,
    idempotent: true,
    destructive: true,
    handler: ({ id, force }) =>
      data(client, {
        method: "DELETE",
        path: `automator_configs/${id}`,
        query: { force },
      }),
  });
}

function actionExecutor(category: ActionCategory): string {
  switch (category) {
    case "read":
      return "surfmeter_execute_read_action";
    case "write":
      return "surfmeter_execute_write_action";
    case "destructive":
      return "surfmeter_execute_destructive_action";
  }
}

function actionSchema(action: ActionDefinition): Record<string, unknown> {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(
    z.object(action.schema as z.ZodRawShape),
    { io: "input" },
  ) as Record<string, unknown>;
  return schema;
}

function actionParameters(action: ActionDefinition): string[] {
  return Object.keys(action.schema);
}

function actionSummary(action: ActionDefinition, withSchema: boolean) {
  const schema = actionSchema(action);
  return {
    id: action.name,
    description: action.description,
    category: action.category,
    executor: actionExecutor(action.category),
    ...(withSchema
      ? { input_schema: schema }
      : {
          parameters: actionParameters(action),
          required_parameters: (schema.required as string[] | undefined) ?? [],
        }),
  };
}

const searchStopWords = new Set([
  "a",
  "all",
  "an",
  "and",
  "by",
  "for",
  "from",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "surfmeter",
  "the",
  "to",
  "want",
  "with",
]);

function stem(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function searchTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !searchStopWords.has(token))
    .map(stem);
}

type SearchField = "name" | "parameters" | "description";

/** Field weights for the BM25F-style score: the name says most about intent. */
const searchFieldWeights: Record<SearchField, number> = {
  name: 3,
  parameters: 0.5,
  description: 1,
};

interface SearchDocument {
  action: ActionDefinition;
  verb: string;
  fields: Record<SearchField, string[]>;
  phrase: { description: string; name: string };
}

/**
 * Rank catalog actions for a free-text query with a BM25F-style score over
 * the action name, its parameter names, and its description. A token that
 * starts with a query term of three or more characters counts as half a
 * match, so "config" also finds "configuration".
 */
export function createActionSearch(actions: Iterable<ActionDefinition>) {
  const documents: SearchDocument[] = [...actions].map((action) => ({
    action,
    verb: action.name.split("_")[1] ?? "",
    fields: {
      name: searchTokens(action.name),
      parameters: actionParameters(action).flatMap(searchTokens),
      description: searchTokens(action.description),
    },
    phrase: {
      name: ` ${searchTokens(action.name).join(" ")} `,
      description: action.description.toLowerCase(),
    },
  }));
  const actionVerbs = new Set(documents.map((doc) => stem(doc.verb)));
  const overviewBonus: Record<string, number> = { list: 3, get: 1.5 };
  const fields = Object.keys(searchFieldWeights) as SearchField[];
  const averageLength = Object.fromEntries(
    fields.map((field) => [
      field,
      documents.reduce((sum, doc) => sum + doc.fields[field].length, 0) /
        Math.max(documents.length, 1) || 1,
    ]),
  ) as Record<SearchField, number>;
  const k1 = 1.2;
  const b = 0.75;

  const matches = (tokens: string[], term: string): number =>
    tokens.reduce(
      (count, token) =>
        count +
        (token === term
          ? 1
          : term.length >= 3 && token.startsWith(term)
            ? 0.5
            : 0),
      0,
    );

  return (query: string, category?: ActionCategory) => {
    const exact = documents.find(
      (doc) =>
        doc.action.name === query.trim() &&
        (category === undefined || doc.action.category === category),
    );
    const terms = [...new Set(searchTokens(query))];
    // A query that names only a resource ("webhooks", "isp") gets that
    // resource's overview first: list before get before the mutations.
    const queryPhrase = ` ${searchTokens(query).join(" ")} `;
    const resourceOnly = !terms.some((term) => actionVerbs.has(term));
    const normalizedQuery = query
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    const candidates = documents.filter(
      (doc) => category === undefined || doc.action.category === category,
    );
    const idf = new Map(
      terms.map((term) => {
        const frequency = documents.filter((doc) =>
          fields.some((field) => matches(doc.fields[field], term) > 0),
        ).length;
        return [
          term,
          Math.log(
            1 + (documents.length - frequency + 0.5) / (frequency + 0.5),
          ),
        ];
      }),
    );

    return candidates
      .map((doc) => {
        let score = 0;
        for (const term of terms) {
          let weighted = 0;
          for (const field of fields) {
            const tokens = doc.fields[field];
            const frequency = matches(tokens, term);
            if (frequency > 0) {
              weighted +=
                (searchFieldWeights[field] * frequency) /
                (1 - b + (b * tokens.length) / averageLength[field]);
            }
          }
          score +=
            ((idf.get(term) ?? 0) * weighted * (k1 + 1)) / (weighted + k1);
        }
        if (score > 0 && resourceOnly) {
          score += overviewBonus[doc.verb] ?? 0;
        }
        if (normalizedQuery.length > 0) {
          if (queryPhrase.length > 2 && doc.phrase.name.includes(queryPhrase)) {
            // A name that is exactly the query beats a longer one containing it.
            score += doc.phrase.name === queryPhrase ? 15 : 10;
          }
          if (doc.phrase.description.includes(normalizedQuery)) {
            score += 3;
          }
        }
        return { action: doc.action, score };
      })
      .filter(({ score }) => score > 0)
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.action.name.localeCompare(right.action.name),
      )
      .map(({ action }) => action)
      .filter((action) => action !== exact?.action)
      .reduce<ActionDefinition[]>(
        (ranked, action) => [...ranked, action],
        exact === undefined ? [] : [exact.action],
      );
  };
}

async function executeCatalogAction(
  catalog: Map<string, ActionDefinition>,
  category: ActionCategory,
  actionId: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const action = catalog.get(actionId);
  if (!action) {
    throw new Error(
      `Unknown action '${actionId}'. Call surfmeter_search_actions first.`,
    );
  }
  if (action.category !== category) {
    throw new Error(
      `Action '${actionId}' is ${action.category}; use ${actionExecutor(action.category)}.`,
    );
  }

  const validation = await z
    .object(action.schema as z.ZodRawShape)
    .safeParseAsync(params);
  if (!validation.success) {
    throw new Error(
      `Invalid parameters for '${actionId}': ${z.prettifyError(validation.error)}`,
    );
  }
  return action.handler(validation.data);
}

function registerCatalogTools(
  server: McpServer,
  client: SurfmeterClient,
  catalog: Map<string, ActionDefinition>,
): void {
  registerActive(server, {
    name: "surfmeter_get_clients",
    description:
      "Get one Surfmeter client when id is supplied, or list a bounded page of visible clients. Use sort and order for questions such as the newest or most recently seen clients, and fields to keep records small. List responses include total and next_offset pagination metadata.",
    schema: {
      id: id.optional(),
      offset: clientPageOffset,
      limit: clientPageLimit,
      ...clientListOptions,
    },
    readOnly: true,
    structured: true,
    handler: ({ id, offset, limit, ...options }) =>
      id === undefined
        ? clientPage(client, offset, limit, options)
        : data(client, { path: `clients/${id}` }),
  });

  registerActive(server, {
    name: "surfmeter_get_system_status",
    description:
      "Read server metadata, license usage, fleet health, one client's status history, detection thresholds, or Surfmeter AI status. fleet_health includes state_counts for the whole fleet.",
    schema: {
      resource: z.enum([
        "version",
        "measurement_options",
        "license_usage",
        "fleet_health",
        "client_status_records",
        "degraded_detection_config",
        "ai_status",
      ]),
      start_time: z
        .string()
        .optional()
        .describe(
          "ISO 8601 time. license_usage groups by calendar month and covers every month when omitted",
        ),
      end_time: z.string().optional().describe("ISO 8601 time"),
      extended: licenseExtended,
      registration_key_id: numericId.optional(),
      client_id: numericId.optional(),
      state: fleetHealthState.optional(),
      offset: clientPageOffset,
      limit: systemStatusLimit.describe(
        "Page size; fleet_health pages hold at most 25 entries",
      ),
    },
    readOnly: true,
    handler: ({
      resource,
      start_time,
      end_time,
      extended,
      registration_key_id,
      client_id,
      state,
      offset,
      limit,
    }) => {
      if (resource === "license_usage") {
        return data(client, {
          path: "license_usage",
          query: {
            start_time,
            end_time,
            extended,
            registration_key_id,
          },
        });
      }
      if (resource === "fleet_health") {
        return fleetHealthPage(client, offset, Math.min(limit, 25), state);
      }
      if (resource === "client_status_records") {
        if (client_id === undefined) {
          throw new Error(
            "client_id is required when resource is client_status_records",
          );
        }
        return data(client, {
          path: `clients/${client_id}/system_status_records`,
          query: { start_time, end_time, limit },
        });
      }
      if (resource === "degraded_detection_config") {
        return data(client, {
          path: "data_owner/degraded_detection_config",
        });
      }
      return data(client, {
        path: resource === "ai_status" ? "ai_assistant/status" : resource,
      });
    },
  });

  const searchActions = createActionSearch(catalog.values());
  const actionResult = z.object({
    id: z.string(),
    description: z.string(),
    category: z.enum(["read", "write", "destructive"]),
    executor: z.string(),
    input_schema: z.record(z.string(), z.unknown()).optional(),
    parameters: z.array(z.string()).optional(),
    required_parameters: z.array(z.string()).optional(),
  });

  registerActive(server, {
    name: "surfmeter_search_actions",
    description:
      "Find Surfmeter operations that have no tool of their own, by intent or by exact action ID. Each result carries the action ID, safety category, the executor tool to call, and its input_schema, so the action can be executed directly. A query naming only a resource, such as webhooks, lists its list and get actions first; total_matches tells whether raising limit would show more.",
    schema: {
      query: z.string().min(1),
      category: z.enum(["read", "write", "destructive"]).optional(),
      limit: z.number().int().min(1).max(20).default(5),
      detail: z
        .enum(["full", "names"])
        .default("full")
        .describe(
          "full returns each action's input_schema; names returns only parameter names, for a cheaper overview",
        ),
    },
    outputSchema: {
      actions: z.array(actionResult),
      total_matches: z.number().int(),
    },
    readOnly: true,
    openWorld: false,
    handler: ({ query, category, limit, detail }) => {
      const matches = searchActions(query, category);
      return {
        actions: matches
          .slice(0, limit)
          .map((action) => actionSummary(action, detail === "full")),
        total_matches: matches.length,
      };
    },
  });

  const executorSchema = {
    action_id: z
      .string()
      .min(1)
      .describe("Action ID from surfmeter_search_actions"),
    params: jsonObject
      .default({})
      .describe("Arguments matching the action's input_schema"),
  };
  for (const category of ["read", "write", "destructive"] as const) {
    registerActive(server, {
      name: actionExecutor(category),
      ...(category === "destructive"
        ? { meta: { "anthropic/requiresUserInteraction": true } }
        : {}),
      description:
        category === "read"
          ? "Execute a read-only Surfmeter action found with surfmeter_search_actions."
          : category === "write"
            ? "Execute a non-destructive Surfmeter mutation found with surfmeter_search_actions."
            : "Execute a destructive Surfmeter action found with surfmeter_search_actions: deletes, revocations, merges, and client disabling. Confirm exact targets and consequences with the user first.",
      schema: executorSchema,
      readOnly: category === "read",
      destructive: category === "destructive",
      handler: ({ action_id, params }) =>
        executeCatalogAction(catalog, category, action_id, params),
    });
  }
}
