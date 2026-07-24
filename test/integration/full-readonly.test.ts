import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config.js";
import { createServer } from "../../src/server.js";

const enabled =
  Boolean(process.env.API_ENDPOINT && process.env.API_KEY) &&
  process.env.SURFMETER_FULL_INTEGRATION === "1";

describe.skipIf(!enabled)("full read-only Surfmeter integration", () => {
  it("reads every collection, settings resource, and search service", async () => {
    const server = createServer(loadConfig());
    const protocolClient = new Client({
      name: "surfmeter-full-integration",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    const calls: Array<[string, Record<string, unknown>]> = [
      ["surfmeter_get_system_status", { resource: "version" }],
      ["surfmeter_get_system_status", { resource: "measurement_options" }],
      [
        "surfmeter_get_system_status",
        { resource: "license_usage", extended: false },
      ],
      ["surfmeter_get_clients", {}],
      [
        "surfmeter_execute_read_action",
        {
          action_id: "surfmeter_check_client_label",
          params: { label: "__mcp_contract_test__" },
        },
      ],
      ...[
        ["surfmeter_list_client_groups", {}],
        ["surfmeter_list_isps", { name: "__mcp_contract_test__" }],
        ["surfmeter_list_users", {}],
        ["surfmeter_list_api_keys", { kind: "export" }],
        ["surfmeter_list_api_keys", { kind: "client_analytics" }],
        ["surfmeter_list_api_keys", { kind: "client_admin" }],
        ["surfmeter_list_registration_keys", {}],
        ["surfmeter_list_capabilities", {}],
      ].map(
        ([action_id, params]) =>
          ["surfmeter_execute_read_action", { action_id, params }] as [
            string,
            Record<string, unknown>,
          ],
      ),
      ["surfmeter_search_measurements", { body: { size: 0 } }],
      ["surfmeter_search_anomalies", { body: { size: 0 } }],
      ...[
        ["surfmeter_list_anomaly_overrides", {}],
        ["surfmeter_get_anomaly_override_dimensions", {}],
        ["surfmeter_get_settings", {}],
        ["surfmeter_get_anomaly_config", {}],
        ["surfmeter_get_ai_usage", {}],
      ].map(
        ([action_id, params]) =>
          ["surfmeter_execute_read_action", { action_id, params }] as [
            string,
            Record<string, unknown>,
          ],
      ),
      ["surfmeter_get_system_status", { resource: "ai_status" }],
    ];

    for (const [name, args] of calls) {
      const response = await protocolClient.callTool({
        name,
        arguments: args,
      });
      expect(
        response.isError,
        `${name}: ${JSON.stringify(response.content)}`,
      ).not.toBe(true);
      expect(response.content.length, name).toBeGreaterThan(0);
    }

    await protocolClient.close();
    await server.close();
  }, 60_000);
});
