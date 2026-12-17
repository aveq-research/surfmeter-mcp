import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { analyticsGuidance } from "./analytics.js";
import { SurfmeterClient } from "./client.js";
import type { SurfmeterConfig, ToolMode } from "./config.js";
import { docsGuidance } from "./documentation.js";
import { registerSurfmeterTools } from "./tools.js";
import { packageVersion } from "./version.js";

const scope =
  "AVEQ Surfmeter management API: probes (clients), measurements, anomalies, fleet health, client groups, ISPs, users, API and registration keys, capabilities, probe configs (measurement and schedule configs, presets, service credentials), webhooks, settings, license usage, and the built-in AI assistant.";

const conventions =
  "Client, fleet-health, and CSV export results are paginated; follow pagination.next_offset until null only when every item is needed. Elasticsearch exact text matches, aggregations, and sorts should use .keyword fields; set the measurement index_scope when the measurement family is known.";

/** Host-facing instructions; Claude Code cuts these at 4,096 characters. */
export const serverInstructions: Record<ToolMode, string> = {
  analytics: [
    "Read-only Surfmeter measurements, anomalies and public documentation. Searches default to the last seven days. Use ISO timestamps with explicit start and end for another period.",
    analyticsGuidance,
    docsGuidance,
  ].join(" "),
  catalog: [
    scope,
    "Use surfmeter_search_docs and surfmeter_read_docs directly.",
    docsGuidance,
    "Use surfmeter_get_clients, surfmeter_search_measurements, surfmeter_search_anomalies, surfmeter_update_client, and surfmeter_get_system_status directly.",
    "For every other operation, call surfmeter_search_actions with the intent or the exact action ID. Each result names the executor and carries the input_schema; call that executor with action_id and params.",
    "Never pass a write action to the read executor or a destructive action to the write executor. Confirm exact targets and consequences with the user before calling surfmeter_execute_destructive_action.",
    conventions,
  ].join(" "),
  direct: [
    scope,
    "Use surfmeter_search_docs and surfmeter_read_docs directly.",
    docsGuidance,
    "Every operation is its own surfmeter_* tool. Common starting points are surfmeter_list_clients, surfmeter_search_measurements, surfmeter_search_anomalies, and surfmeter_list_fleet_health.",
    "Tools marked destructive delete, revoke, merge, or disable; confirm exact targets and consequences with the user before calling them.",
    conventions,
  ].join(" "),
};

export function createServer(config: SurfmeterConfig): McpServer {
  const mode = config.toolMode ?? "catalog";
  const server = new McpServer(
    {
      name: "surfmeter",
      version: packageVersion,
    },
    { instructions: serverInstructions[mode] },
  );

  registerSurfmeterTools(server, new SurfmeterClient(config), mode);
  return server;
}
