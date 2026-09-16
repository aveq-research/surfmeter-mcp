import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { SurfmeterClient } from "./client.js";
import type { SurfmeterConfig } from "./config.js";
import { registerSurfmeterTools } from "./tools.js";
import { packageVersion } from "./version.js";

export function createServer(config: SurfmeterConfig): McpServer {
  const server = new McpServer(
    {
      name: "surfmeter",
      version: packageVersion,
    },
    {
      instructions:
        "Use the promoted client, measurement, anomaly, and system-status tools directly. Client and fleet-health lists are paginated; follow pagination.next_offset until null only when every matching item is needed. For every other operation, call surfmeter_search_actions, then use the executor named in its result. Call surfmeter_describe_action when the exact schema is needed. Never pass a write action to the read executor or a destructive action to the normal write executor. Confirm exact targets and consequences before calling surfmeter_execute_destructive_action. Elasticsearch exact text matches, aggregations, and sorts should use .keyword fields; use measurement index_scope when the measurement family is known.",
    },
  );

  registerSurfmeterTools(server, new SurfmeterClient(config));
  return server;
}
