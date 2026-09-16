import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createServer } from "../src/server.js";

interface MutationCase {
  args: Record<string, unknown>;
  method: string;
  name: string;
  path: string;
}

const cases: MutationCase[] = [
  {
    name: "surfmeter_update_client",
    args: { id: 1, label: "probe", tags: ["lab"] },
    method: "PUT",
    path: "/clients/1",
  },
  ...(["disable", "mute", "unmute"] as const).map((action) => ({
    name: `surfmeter_${action}_client`,
    args: { id: 1 },
    method: "POST",
    path: `/clients/1/${action}`,
  })),
  {
    name: "surfmeter_update_client_notification_preferences",
    args: { id: 1, system_health_notifications_muted: true },
    method: "PATCH",
    path: "/clients/1/notification_preferences",
  },
  {
    name: "surfmeter_create_client_group",
    args: { name: "Lab" },
    method: "POST",
    path: "/client_groups",
  },
  {
    name: "surfmeter_update_client_group",
    args: { id: 2, description: "Vienna" },
    method: "PUT",
    path: "/client_groups/2",
  },
  {
    name: "surfmeter_delete_client_group",
    args: { id: 2 },
    method: "DELETE",
    path: "/client_groups/2",
  },
  {
    name: "surfmeter_create_isp_contract",
    args: { client_id: 1, isp_id: 3, name: "Fiber" },
    method: "POST",
    path: "/clients/1/isp_contracts",
  },
  {
    name: "surfmeter_update_isp_contract",
    args: { client_id: 1, id: 4, isp_id: 3, name: "Fiber" },
    method: "PUT",
    path: "/clients/1/isp_contracts/4",
  },
  {
    name: "surfmeter_delete_isp_contract",
    args: { client_id: 1, id: 4 },
    method: "DELETE",
    path: "/clients/1/isp_contracts/4",
  },
  {
    name: "surfmeter_create_isp",
    args: { name: "ISP", country: "AT", type: "FixedIsp" },
    method: "POST",
    path: "/isps",
  },
  {
    name: "surfmeter_update_isp",
    args: { id: 3, name: "ISP 2" },
    method: "PUT",
    path: "/isps/3",
  },
  {
    name: "surfmeter_merge_isp",
    args: { id: 3, target_id: 5 },
    method: "POST",
    path: "/isps/3/merge_into",
  },
  {
    name: "surfmeter_delete_isp",
    args: { id: 3 },
    method: "DELETE",
    path: "/isps/3",
  },
  {
    name: "surfmeter_create_user",
    args: {
      email: "agent@example.test",
      username: "agent",
      role: "viewer",
    },
    method: "POST",
    path: "/client_admin_users",
  },
  {
    name: "surfmeter_update_user",
    args: {
      id: 6,
      first_name: "Agent",
      notification_config: { client_degraded: true },
    },
    method: "PUT",
    path: "/client_admin_users/6",
  },
  {
    name: "surfmeter_request_user_email_change",
    args: { id: 6, email: "new@example.test" },
    method: "POST",
    path: "/client_admin_users/6/email_change",
  },
  {
    name: "surfmeter_cancel_user_email_change",
    args: { id: 6 },
    method: "DELETE",
    path: "/client_admin_users/6/email_change",
  },
  {
    name: "surfmeter_delete_user",
    args: { id: 6 },
    method: "DELETE",
    path: "/client_admin_users/6",
  },
  ...(["export", "client_analytics", "client_admin"] as const).flatMap(
    (kind) => [
      {
        name: "surfmeter_create_api_key",
        args: { kind, name: "Agent key" },
        method: "POST",
        path: `/${kind}_api_keys`,
      },
      {
        name: "surfmeter_revoke_api_key",
        args: { kind, id: 7 },
        method: "DELETE",
        path: `/${kind}_api_keys/7`,
      },
    ],
  ),
  {
    name: "surfmeter_create_registration_key",
    args: { comment: "Agent key" },
    method: "POST",
    path: "/registration_keys",
  },
  {
    name: "surfmeter_update_registration_key",
    args: { id: 8, testing: true },
    method: "PUT",
    path: "/registration_keys/8",
  },
  {
    name: "surfmeter_delete_registration_key",
    args: { id: 8 },
    method: "DELETE",
    path: "/registration_keys/8",
  },
  {
    name: "surfmeter_create_capability",
    args: { name: "Video" },
    method: "POST",
    path: "/capabilities",
  },
  {
    name: "surfmeter_update_capability",
    args: { id: 9, comment: "Updated" },
    method: "PUT",
    path: "/capabilities/9",
  },
  {
    name: "surfmeter_delete_capability",
    args: { id: 9 },
    method: "DELETE",
    path: "/capabilities/9",
  },
  {
    name: "surfmeter_resolve_anomalies",
    args: { anomaly_ids: ["rule::pass::123"] },
    method: "PATCH",
    path: "/anomaly_events/resolve",
  },
  {
    name: "surfmeter_create_anomaly_override",
    args: {
      scope: { measurement_type: "VideoMeasurement" },
      level: "fewer",
    },
    method: "POST",
    path: "/anomaly_detection_overrides",
  },
  {
    name: "surfmeter_update_anomaly_override",
    args: { id: 10, level: "more" },
    method: "PUT",
    path: "/anomaly_detection_overrides/10",
  },
  {
    name: "surfmeter_submit_anomaly_feedback",
    args: {
      scope: { detection_pass: "spike" },
      direction: "down",
    },
    method: "POST",
    path: "/anomaly_detection_overrides/feedback",
  },
  {
    name: "surfmeter_delete_anomaly_override",
    args: { id: 10 },
    method: "DELETE",
    path: "/anomaly_detection_overrides/10",
  },
  {
    name: "surfmeter_delete_anomaly_overrides",
    args: { ids: [10, 11] },
    method: "DELETE",
    path: "/anomaly_detection_overrides",
  },
  {
    name: "surfmeter_update_settings",
    args: {
      offline_threshold_minutes: 15,
      client_offline_detection_enabled: true,
      client_degraded_detection_enabled: true,
    },
    method: "PUT",
    path: "/data_owner/settings",
  },
  {
    name: "surfmeter_update_anomaly_config",
    args: { sensitivity: "medium" },
    method: "PUT",
    path: "/data_owner/anomaly_detection_config",
  },
  {
    name: "surfmeter_update_degraded_detection_config",
    args: { cpu_warning_percent: 80, cpu_critical_percent: 90 },
    method: "PUT",
    path: "/data_owner/degraded_detection_config",
  },
  {
    name: "surfmeter_explain_measurement",
    args: { measurement: { id: "measurement-1" } },
    method: "POST",
    path: "/ai_assistant/explain",
  },
  {
    name: "surfmeter_explain_anomaly",
    args: { anomaly: { anomaly_id: "anomaly-1" } },
    method: "POST",
    path: "/ai_assistant/explain_anomaly",
  },
  {
    name: "surfmeter_ai_chat",
    args: { messages: [{ role: "user", content: "Hello" }] },
    method: "POST",
    path: "/ai_assistant/chat",
  },
];

const destructiveActions = new Set([
  "surfmeter_disable_client",
  "surfmeter_delete_client_group",
  "surfmeter_delete_isp_contract",
  "surfmeter_merge_isp",
  "surfmeter_delete_isp",
  "surfmeter_delete_user",
  "surfmeter_revoke_api_key",
  "surfmeter_delete_registration_key",
  "surfmeter_delete_capability",
  "surfmeter_delete_anomaly_override",
  "surfmeter_delete_anomaly_overrides",
]);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mutation tool contracts", () => {
  it("maps every mutation tool to the intended method and path", async () => {
    const requests: Array<{ method: string; path: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        requests.push({ method: init?.method ?? "GET", path: url.pathname });
        return Response.json({});
      }),
    );

    const server = createServer({
      apiEndpoint: "https://example.test/client_admin_api/v1",
      apiKey: "client_admin-test",
      timeoutMs: 1_000,
    });
    const protocolClient = new Client({ name: "contracts", version: "1" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    for (const testCase of cases) {
      const response = await protocolClient.callTool({
        name: destructiveActions.has(testCase.name)
          ? "surfmeter_execute_destructive_action"
          : "surfmeter_execute_write_action",
        arguments: {
          action_id: testCase.name,
          params: testCase.args,
        },
      });
      expect(
        response.isError,
        `${testCase.name}: ${JSON.stringify(response.content)}`,
      ).not.toBe(true);
    }

    expect(requests).toEqual(
      cases.map(({ method, path }) => ({
        method,
        path: `/client_admin_api/v1${path}`,
      })),
    );

    await protocolClient.close();
    await server.close();
  });
});
