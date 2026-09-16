import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config.js";
import { createServer } from "../../src/server.js";

const enabled =
  Boolean(process.env.API_ENDPOINT && process.env.API_KEY) &&
  process.env.SURFMETER_WRITE_INTEGRATION === "1";

function responseData(
  response: Awaited<ReturnType<Client["callTool"]>>,
): unknown {
  expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
  const text = response.content.find((content) => content.type === "text");
  expect(text?.type).toBe("text");
  return text?.type === "text" ? JSON.parse(text.text) : {};
}

describe.skipIf(!enabled)("write-enabled Surfmeter integration", () => {
  it("round-trips detection settings and owned-client notification preferences", async () => {
    const server = createServer(loadConfig());
    const protocolClient = new Client({
      name: "surfmeter-write-integration",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    try {
      const settings = responseData(
        await protocolClient.callTool({
          name: "surfmeter_execute_read_action",
          arguments: { action_id: "surfmeter_get_settings", params: {} },
        }),
      ) as {
        settings?: {
          client_degraded_detection_enabled?: boolean;
          client_offline_detection_enabled?: boolean;
        };
      };
      const settingsParams: Record<string, boolean> = {};
      if (
        typeof settings.settings?.client_offline_detection_enabled === "boolean"
      ) {
        settingsParams.client_offline_detection_enabled =
          settings.settings.client_offline_detection_enabled;
      }
      if (
        typeof settings.settings?.client_degraded_detection_enabled ===
        "boolean"
      ) {
        settingsParams.client_degraded_detection_enabled =
          settings.settings.client_degraded_detection_enabled;
      }
      responseData(
        await protocolClient.callTool({
          name: "surfmeter_execute_write_action",
          arguments: {
            action_id: "surfmeter_update_settings",
            params: settingsParams,
          },
        }),
      );

      const users = responseData(
        await protocolClient.callTool({
          name: "surfmeter_execute_read_action",
          arguments: { action_id: "surfmeter_list_users", params: {} },
        }),
      ) as {
        users?: Array<{
          id: number;
          notification_config?: { client_degraded?: boolean };
        }>;
      };
      const userWithHealthPreference = users.users?.find(
        (user) =>
          typeof user.notification_config?.client_degraded === "boolean",
      );
      if (userWithHealthPreference) {
        responseData(
          await protocolClient.callTool({
            name: "surfmeter_execute_write_action",
            arguments: {
              action_id: "surfmeter_update_user",
              params: {
                id: userWithHealthPreference.id,
                notification_config: {
                  client_degraded:
                    userWithHealthPreference.notification_config
                      ?.client_degraded,
                },
              },
            },
          }),
        );
      }

      const thresholds = responseData(
        await protocolClient.callTool({
          name: "surfmeter_execute_read_action",
          arguments: {
            action_id: "surfmeter_get_degraded_detection_config",
            params: {},
          },
        }),
      ) as { degraded_detection_config?: Record<string, number | null> };
      responseData(
        await protocolClient.callTool({
          name: "surfmeter_execute_write_action",
          arguments: {
            action_id: "surfmeter_update_degraded_detection_config",
            params: thresholds.degraded_detection_config ?? {},
          },
        }),
      );

      let offset = 0;
      let ownedClient:
        | {
            access_level?: string;
            anomalies_muted?: boolean;
            id: number;
            offline_notifications_muted?: boolean;
            system_health_notifications_muted?: boolean;
          }
        | undefined;
      while (!ownedClient) {
        const page = responseData(
          await protocolClient.callTool({
            name: "surfmeter_get_clients",
            arguments: { offset, limit: 25 },
          }),
        ) as {
          clients?: Array<{
            access_level?: string;
            anomalies_muted?: boolean;
            id: number;
            offline_notifications_muted?: boolean;
            system_health_notifications_muted?: boolean;
          }>;
          pagination?: { next_offset?: number | null };
        };
        ownedClient = page.clients?.find(
          (client) => client.access_level === "owner",
        );
        const nextOffset = page.pagination?.next_offset;
        if (ownedClient || nextOffset === null || nextOffset === undefined) {
          break;
        }
        offset = nextOffset;
      }

      if (ownedClient) {
        responseData(
          await protocolClient.callTool({
            name: "surfmeter_execute_write_action",
            arguments: {
              action_id: "surfmeter_update_client_notification_preferences",
              params: {
                id: ownedClient.id,
                anomalies_muted: ownedClient.anomalies_muted,
                offline_notifications_muted:
                  ownedClient.offline_notifications_muted,
                system_health_notifications_muted:
                  ownedClient.system_health_notifications_muted,
              },
            },
          }),
        );
      }
    } finally {
      await protocolClient.close();
      await server.close();
    }
  }, 60_000);
});
