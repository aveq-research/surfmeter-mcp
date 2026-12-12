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
  {
    name: "surfmeter_assign_client_configs",
    args: { id: 1, public_config_id: 5, automator_config_id: null },
    method: "PUT",
    path: "/clients/1",
  },
  {
    name: "surfmeter_assign_client_group_configs",
    args: { id: 2, public_config_id: 5, automator_config_id: 6 },
    method: "POST",
    path: "/client_groups/2/assign_configs",
  },
  {
    name: "surfmeter_update_kpi_thresholds",
    args: { kpi_threshold_overrides: {} },
    method: "PUT",
    path: "/data_owner/kpi_thresholds",
  },
  {
    name: "surfmeter_create_webhook",
    args: {
      name: "Ops",
      url: "https://hooks.example.test/surfmeter",
      event_types: ["anomaly.opened"],
    },
    method: "POST",
    path: "/webhooks",
  },
  {
    name: "surfmeter_update_webhook",
    args: { id: 7, enabled: false },
    method: "PUT",
    path: "/webhooks/7",
  },
  {
    name: "surfmeter_delete_webhook",
    args: { id: 7 },
    method: "DELETE",
    path: "/webhooks/7",
  },
  {
    name: "surfmeter_test_webhook",
    args: { id: 7 },
    method: "POST",
    path: "/webhooks/7/test",
  },
  {
    name: "surfmeter_enable_webhook",
    args: { id: 7 },
    method: "POST",
    path: "/webhooks/7/enable",
  },
  {
    name: "surfmeter_rotate_webhook_secret",
    args: { id: 7 },
    method: "POST",
    path: "/webhooks/7/rotate_secret",
  },
  {
    name: "surfmeter_redeliver_webhook_delivery",
    args: { webhook_id: 7, id: 8 },
    method: "POST",
    path: "/webhooks/7/deliveries/8/redeliver",
  },
  {
    name: "surfmeter_apply_config_preset",
    args: { key: "video_basic", intensity: "light" },
    method: "POST",
    path: "/config_presets/video_basic/apply",
  },
  {
    name: "surfmeter_create_study_description",
    args: { name: "YouTube", data: { type: "video", subject: "youtube" } },
    method: "POST",
    path: "/study_descriptions",
  },
  {
    name: "surfmeter_update_study_description",
    args: { id: 9, name: "YouTube 4K" },
    method: "PUT",
    path: "/study_descriptions/9",
  },
  {
    name: "surfmeter_delete_study_description",
    args: { id: 9 },
    method: "DELETE",
    path: "/study_descriptions/9",
  },
  {
    name: "surfmeter_create_service_credential",
    args: { name: "Netflix", service: "netflix", username: "probe" },
    method: "POST",
    path: "/service_credentials",
  },
  {
    name: "surfmeter_update_service_credential",
    args: { id: 10, username: "probe2" },
    method: "PUT",
    path: "/service_credentials/10",
  },
  {
    name: "surfmeter_delete_service_credential",
    args: { id: 10 },
    method: "DELETE",
    path: "/service_credentials/10",
  },
  {
    name: "surfmeter_create_measurement_config",
    args: { name: "Video", study_description_version_ids: [11, 12] },
    method: "POST",
    path: "/public_configs",
  },
  {
    name: "surfmeter_import_measurement_config",
    args: { name: "Imported", document: { version: 1, studies: [] } },
    method: "POST",
    path: "/public_configs/import",
  },
  {
    name: "surfmeter_update_measurement_config",
    args: { id: 5, description: "Video studies" },
    method: "PUT",
    path: "/public_configs/5",
  },
  {
    name: "surfmeter_publish_measurement_config",
    args: { id: 5 },
    method: "POST",
    path: "/public_configs/5/publish",
  },
  {
    name: "surfmeter_rollback_measurement_config",
    args: { id: 5, version_id: 13 },
    method: "POST",
    path: "/public_configs/5/rollback",
  },
  {
    name: "surfmeter_duplicate_measurement_config",
    args: { id: 5 },
    method: "POST",
    path: "/public_configs/5/duplicate",
  },
  {
    name: "surfmeter_delete_measurement_config",
    args: { id: 5, force: true },
    method: "DELETE",
    path: "/public_configs/5",
  },
  {
    name: "surfmeter_create_schedule_config",
    args: { name: "Hourly", public_config_id: 5, study_schedules: [] },
    method: "POST",
    path: "/automator_configs",
  },
  {
    name: "surfmeter_import_schedule_config",
    args: { name: "Imported", document: {}, public_config_id: 5 },
    method: "POST",
    path: "/automator_configs/import",
  },
  {
    name: "surfmeter_update_schedule_config",
    args: { id: 6, template: true, template_client_tags: ["lab"] },
    method: "PUT",
    path: "/automator_configs/6",
  },
  {
    name: "surfmeter_publish_schedule_config",
    args: { id: 6 },
    method: "POST",
    path: "/automator_configs/6/publish",
  },
  {
    name: "surfmeter_rollback_schedule_config",
    args: { id: 6, version_id: 14 },
    method: "POST",
    path: "/automator_configs/6/rollback",
  },
  {
    name: "surfmeter_duplicate_schedule_config",
    args: { id: 6 },
    method: "POST",
    path: "/automator_configs/6/duplicate",
  },
  {
    name: "surfmeter_delete_schedule_config",
    args: { id: 6 },
    method: "DELETE",
    path: "/automator_configs/6",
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
  "surfmeter_delete_webhook",
  "surfmeter_rotate_webhook_secret",
  "surfmeter_delete_study_description",
  "surfmeter_delete_service_credential",
  "surfmeter_delete_measurement_config",
  "surfmeter_delete_schedule_config",
]);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mutation tool contracts", () => {
  it.each([
    "catalog",
    "direct",
  ] as const)("maps every mutation to the intended method and path in %s mode", async (toolMode) => {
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
      toolMode,
    });
    const protocolClient = new Client({ name: "contracts", version: "1" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    const tools = new Map(
      (await protocolClient.listTools()).tools.map((tool) => [tool.name, tool]),
    );
    for (const testCase of cases) {
      const destructive = destructiveActions.has(testCase.name);
      const response = await protocolClient.callTool(
        toolMode === "direct"
          ? { name: testCase.name, arguments: testCase.args }
          : {
              name: destructive
                ? "surfmeter_execute_destructive_action"
                : "surfmeter_execute_write_action",
              arguments: { action_id: testCase.name, params: testCase.args },
            },
      );
      if (toolMode === "direct") {
        expect(
          tools.get(testCase.name)?.annotations,
          testCase.name,
        ).toMatchObject({ readOnlyHint: false, destructiveHint: destructive });
      }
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
