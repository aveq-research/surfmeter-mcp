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
      ["surfmeter_get_system_status", { resource: "fleet_health", limit: 5 }],
      [
        "surfmeter_get_system_status",
        { resource: "degraded_detection_config" },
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
      [
        "surfmeter_search_measurements",
        { body: { size: 0 }, index_scope: "video" },
      ],
      ["surfmeter_search_anomalies", { body: { size: 0 } }],
      ...[
        ["surfmeter_list_anomaly_overrides", {}],
        ["surfmeter_get_anomaly_override_dimensions", {}],
        ["surfmeter_get_settings", {}],
        ["surfmeter_get_degraded_detection_config", {}],
        ["surfmeter_get_anomaly_config", {}],
        ["surfmeter_get_ai_usage", {}],
        ["surfmeter_get_kpi_thresholds", {}],
        ["surfmeter_list_webhook_event_types", {}],
        ["surfmeter_list_webhooks", {}],
        ["surfmeter_list_study_descriptions", {}],
        ["surfmeter_list_service_credentials", {}],
        ["surfmeter_list_measurement_configs", {}],
        ["surfmeter_list_schedule_configs", {}],
        ["surfmeter_list_config_presets", {}],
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

    const clientsResponse = await protocolClient.callTool({
      name: "surfmeter_get_clients",
      arguments: { limit: 1 },
    });
    const clientsText = clientsResponse.content.find(
      (content) => content.type === "text",
    );
    const clientsPayload =
      clientsText?.type === "text"
        ? (JSON.parse(clientsText.text) as {
            clients?: Array<{ id?: number }>;
          })
        : {};
    const firstClientId = clientsPayload.clients?.[0]?.id;
    if (firstClientId !== undefined) {
      const statusResponse = await protocolClient.callTool({
        name: "surfmeter_get_system_status",
        arguments: {
          resource: "client_status_records",
          client_id: firstClientId,
          limit: 1,
        },
      });
      expect(statusResponse.isError).not.toBe(true);
    }

    const registrationKeysResponse = await protocolClient.callTool({
      name: "surfmeter_execute_read_action",
      arguments: {
        action_id: "surfmeter_list_registration_keys",
        params: {},
      },
    });
    const registrationKeysText = registrationKeysResponse.content.find(
      (content) => content.type === "text",
    );
    const registrationKeysPayload =
      registrationKeysText?.type === "text"
        ? (JSON.parse(registrationKeysText.text) as {
            registration_keys?: Array<{ id?: number }>;
          })
        : {};
    const firstRegistrationKeyId =
      registrationKeysPayload.registration_keys?.[0]?.id;
    if (firstRegistrationKeyId !== undefined) {
      const licenseResponse = await protocolClient.callTool({
        name: "surfmeter_get_system_status",
        arguments: {
          resource: "license_usage",
          extended: true,
          registration_key_id: firstRegistrationKeyId,
        },
      });
      expect(licenseResponse.isError).not.toBe(true);
    }

    await protocolClient.close();
    await server.close();
  }, 60_000);
});
