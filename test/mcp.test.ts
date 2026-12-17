import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ToolMode } from "../src/config.js";
import { createServer } from "../src/server.js";
import { packageVersion } from "../src/version.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function connect(toolMode: ToolMode) {
  const server = createServer({
    apiEndpoint: "http://localhost:3001/client_admin_api/v1",
    apiKey: "client_admin-test",
    timeoutMs: 1_000,
    toolMode,
  });
  const protocolClient = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    protocolClient.connect(clientTransport),
  ]);
  return { protocolClient, server };
}

describe("Surfmeter MCP protocol surface", () => {
  it("registers exactly six bounded reads in analytics mode", async () => {
    const send = vi.fn(async (_url: unknown, _init: RequestInit) =>
      Response.json({ hits: { hits: [] } }),
    );
    vi.stubGlobal("fetch", send);
    const { protocolClient, server } = await connect("analytics");
    try {
      const { tools } = await protocolClient.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "surfmeter_get_anomaly",
        "surfmeter_get_measurement",
        "surfmeter_read_docs",
        "surfmeter_search_anomalies",
        "surfmeter_search_docs",
        "surfmeter_search_measurements",
      ]);
      expect(
        tools.every(
          (t) => t.annotations?.readOnlyHint && !t.annotations.destructiveHint,
        ),
      ).toBe(true);
      for (const name of [
        "surfmeter_update_client",
        "surfmeter_resolve_anomalies",
        "surfmeter_execute_read_action",
      ]) {
        expect(
          (await protocolClient.callTool({ name, arguments: {} })).isError,
        ).toBe(true);
      }
      expect(
        (
          await protocolClient.callTool({
            name: "surfmeter_search_measurements",
            arguments: { body: { size: 101 } },
          })
        ).isError,
      ).toBe(true);
      expect(send).not.toHaveBeenCalled();
      await protocolClient.callTool({
        name: "surfmeter_search_measurements",
        arguments: { body: { size: 1, index_scope: "video", _source: true } },
      });
      expect(send).toHaveBeenCalledOnce();
      const payload = JSON.parse(String(send.mock.calls[0]?.[1].body));
      expect(payload).toMatchObject({
        index_scope: "video",
        body: { size: 1, _source: expect.arrayContaining(["id"]) },
      });
      expect(payload.body).not.toHaveProperty("index_scope");
    } finally {
      await protocolClient.close();
      await server.close();
    }
  });

  it("lists annotated tools and invokes the API through MCP", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      if (url.pathname.endsWith("/clients")) {
        return Response.json({ clients: [{ id: 1, label: "lab" }] });
      }
      return Response.json({ version: "test" });
    });
    vi.stubGlobal("fetch", fetchMock);

    const server = createServer({
      apiEndpoint: "http://localhost:3001/client_admin_api/v1",
      apiKey: "client_admin-test",
      timeoutMs: 1_000,
    });
    const protocolClient = new Client({
      name: "surfmeter-mcp-tests",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    expect(protocolClient.getServerVersion()).toEqual({
      name: "surfmeter",
      version: packageVersion,
    });

    const tools = await protocolClient.listTools();
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual(
      [
        "surfmeter_execute_destructive_action",
        "surfmeter_execute_read_action",
        "surfmeter_execute_write_action",
        "surfmeter_get_clients",
        "surfmeter_get_system_status",
        "surfmeter_search_docs",
        "surfmeter_read_docs",
        "surfmeter_search_actions",
        "surfmeter_search_anomalies",
        "surfmeter_search_measurements",
        "surfmeter_update_client",
      ].sort(),
    );
    expect(
      tools.tools.find((tool) => tool.name === "surfmeter_get_clients"),
    ).toMatchObject({
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    });
    expect(
      tools.tools.find(
        (tool) => tool.name === "surfmeter_execute_destructive_action",
      ),
    ).toMatchObject({
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      _meta: { "anthropic/requiresUserInteraction": true },
    });
    expect(
      tools.tools.find((tool) => tool.name === "surfmeter_update_client"),
    ).toMatchObject({
      annotations: { readOnlyHint: false, idempotentHint: true },
    });
    expect(
      tools.tools
        .filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === true)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(
      [
        "surfmeter_execute_read_action",
        "surfmeter_get_clients",
        "surfmeter_search_actions",
        "surfmeter_search_measurements",
      ].sort(),
    );
    expect(
      tools.tools.find((tool) => tool.name === "surfmeter_get_clients")
        ?.inputSchema.properties?.limit,
    ).toMatchObject({ maximum: 25, description: "1 to 25, default 20" });
    for (const tool of tools.tools) {
      expect(Object.keys(tool.annotations ?? {}).sort(), tool.name).toEqual([
        "destructiveHint",
        "idempotentHint",
        "openWorldHint",
        "readOnlyHint",
      ]);
    }

    const result = await protocolClient.callTool({
      name: "surfmeter_get_clients",
      arguments: {},
    });
    expect(result.isError).not.toBe(true);
    expect(result.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining('"label": "lab"'),
      }),
    );
    expect(fetchMock).toHaveBeenCalledOnce();

    const search = await protocolClient.callTool({
      name: "surfmeter_search_actions",
      arguments: { query: "disable client" },
    });
    expect(search.isError).not.toBe(true);
    const [topHit] = (
      search.structuredContent as { actions: Array<Record<string, unknown>> }
    ).actions;
    expect(topHit).toMatchObject({
      id: "surfmeter_disable_client",
      category: "destructive",
      executor: "surfmeter_execute_destructive_action",
      input_schema: {
        type: "object",
        properties: { id: expect.any(Object) },
        required: ["id"],
      },
    });
    expect(topHit?.input_schema).not.toHaveProperty("$schema");
    expect(search.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining('"id": "surfmeter_disable_client"'),
      }),
    );

    const names = await protocolClient.callTool({
      name: "surfmeter_search_actions",
      arguments: { query: "list clients", detail: "names", limit: 1 },
    });
    expect(names.structuredContent).toEqual({
      actions: [
        {
          id: "surfmeter_list_clients",
          description: expect.any(String),
          category: "read",
          executor: "surfmeter_execute_read_action",
          parameters: ["offset", "limit", "sort", "order", "fields"],
          required_parameters: [],
        },
      ],
      total_matches: expect.any(Number),
    });

    await protocolClient.close();
    await server.close();
  });

  it("keeps the server instructions short and mode-specific", async () => {
    for (const toolMode of ["catalog", "direct"] as const) {
      const { protocolClient, server } = await connect(toolMode);
      const instructions = protocolClient.getInstructions() ?? "";
      expect(instructions.length).toBeGreaterThan(0);
      expect(instructions.length).toBeLessThan(4096);
      expect(instructions.startsWith("AVEQ Surfmeter")).toBe(true);
      expect(instructions.includes("surfmeter_search_actions")).toBe(
        toolMode === "catalog",
      );
      await protocolClient.close();
      await server.close();
    }
  });

  it("ranks catalog actions by name, parameters, and description", async () => {
    const { protocolClient, server } = await connect("catalog");
    const expectations: Array<[string, string]> = [
      ["create a registration key", "surfmeter_create_registration_key"],
      ["delete webhook", "surfmeter_delete_webhook"],
      ["license csv", "surfmeter_export_license_usage_csv"],
      ["rollback schedule config", "surfmeter_rollback_schedule_config"],
      ["webhook deliveries", "surfmeter_list_webhook_deliveries"],
      ["surfmeter_get_version", "surfmeter_get_version"],
      ["fleet health warning", "surfmeter_list_fleet_health"],
      ["mute anomalies for a probe", "surfmeter_mute_client"],
      ["list clients", "surfmeter_list_clients"],
      ["webhook", "surfmeter_list_webhooks"],
      ["capability", "surfmeter_list_capabilities"],
      ["isp", "surfmeter_list_isps"],
    ];
    for (const [query, expected] of expectations) {
      const result = await protocolClient.callTool({
        name: "surfmeter_search_actions",
        arguments: { query, detail: "names" },
      });
      const actions = (
        result.structuredContent as { actions: { id: string }[] }
      ).actions;
      expect(actions[0]?.id, query).toBe(expected);
    }

    const writes = await protocolClient.callTool({
      name: "surfmeter_search_actions",
      arguments: { query: "client", category: "write", limit: 20 },
    });
    expect(
      (
        writes.structuredContent as { actions: { category: string }[] }
      ).actions.every(({ category }) => category === "write"),
    ).toBe(true);

    await protocolClient.close();
    await server.close();
  });

  it("returns every action first when searched by exact ID", async () => {
    const direct = await connect("direct");
    const names = (await direct.protocolClient.listTools()).tools.map(
      (tool) => tool.name,
    );
    await direct.protocolClient.close();
    await direct.server.close();

    const { protocolClient, server } = await connect("catalog");
    for (const name of names) {
      const result = await protocolClient.callTool({
        name: "surfmeter_search_actions",
        arguments: { query: name, limit: 1 },
      });
      const [hit] = (
        result.structuredContent as {
          actions: Array<{ id: string; input_schema?: unknown }>;
        }
      ).actions;
      expect(hit?.id, name).toBe(name);
      expect(hit?.input_schema, name).toMatchObject({ type: "object" });
    }
    await protocolClient.close();
    await server.close();
  });

  it("trims event samples and requests license units by default", async () => {
    const urls: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        urls.push(url);
        if (url.pathname.endsWith("/webhooks/event_types")) {
          return Response.json({
            groups: ["clients"],
            event_types: [
              { type: "client.created", group: "clients", sample: { a: 1 } },
            ],
          });
        }
        return Response.json({ monthly_usage: [] });
      }),
    );
    const { protocolClient, server } = await connect("direct");

    const compact = await protocolClient.callTool({
      name: "surfmeter_list_webhook_event_types",
      arguments: {},
    });
    expect(
      JSON.parse(
        compact.content[0]?.type === "text" ? compact.content[0].text : "",
      ),
    ).toEqual({
      groups: ["clients"],
      event_types: [{ type: "client.created", group: "clients" }],
    });
    const full = await protocolClient.callTool({
      name: "surfmeter_list_webhook_event_types",
      arguments: { include_samples: true },
    });
    expect(
      full.content[0]?.type === "text" ? full.content[0].text : "",
    ).toContain('"sample"');

    await protocolClient.callTool({
      name: "surfmeter_get_license_usage",
      arguments: { start_time: "2026-12-01T00:00:00Z" },
    });
    expect(urls[2]?.searchParams.get("extended")).toBe("true");
    await protocolClient.callTool({
      name: "surfmeter_get_license_usage",
      arguments: { extended: false },
    });
    expect(urls[3]?.searchParams.get("extended")).toBe("false");

    await protocolClient.close();
    await server.close();
  });

  it("pages CSV exports by row and keeps the header", async () => {
    const rows = Array.from(
      { length: 7 },
      (_, index) => `2026-11,uuid-${index},"tag a\ntag b",video`,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(["month,uuid,tags,subject", ...rows].join("\r\n"), {
            headers: { "content-type": "text/csv" },
          }),
      ),
    );
    const { protocolClient, server } = await connect("catalog");

    const page = await protocolClient.callTool({
      name: "surfmeter_execute_read_action",
      arguments: {
        action_id: "surfmeter_export_license_usage_csv",
        params: { offset: 5, limit: 5 },
      },
    });
    expect(page.structuredContent).toBeUndefined();
    expect(
      JSON.parse(page.content[0]?.type === "text" ? page.content[0].text : ""),
    ).toEqual({
      csv: ["month,uuid,tags,subject", rows[5], rows[6]].join("\n"),
      pagination: {
        offset: 5,
        limit: 5,
        returned: 2,
        total: 7,
        has_more: false,
        next_offset: null,
      },
    });

    await protocolClient.close();
    await server.close();
  });

  it("registers every catalog action as its own tool in direct mode", async () => {
    const requests: Array<{ method: string; url: URL }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        requests.push({
          method: init?.method ?? "GET",
          url: new URL(input instanceof Request ? input.url : input.toString()),
        });
        return Response.json({ clients: [{ id: 1 }] });
      }),
    );
    const { protocolClient, server } = await connect("direct");

    const tools = (await protocolClient.listTools()).tools;
    const names = tools.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThan(100);
    for (const catalogTool of [
      "surfmeter_search_actions",
      "surfmeter_execute_read_action",
      "surfmeter_execute_write_action",
      "surfmeter_execute_destructive_action",
      "surfmeter_get_clients",
      "surfmeter_get_system_status",
    ]) {
      expect(names).not.toContain(catalogTool);
    }
    expect(
      tools.find((tool) => tool.name === "surfmeter_disable_client"),
    ).toMatchObject({
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    });
    expect(
      tools.find((tool) => tool.name === "surfmeter_delete_webhook"),
    ).toMatchObject({
      annotations: { destructiveHint: true, idempotentHint: true },
    });
    expect(
      tools.find((tool) => tool.name === "surfmeter_get_version"),
    ).toMatchObject({
      annotations: { readOnlyHint: true, destructiveHint: false },
    });
    expect(
      tools
        .filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === true)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(
      [
        "surfmeter_list_clients",
        "surfmeter_list_fleet_health",
        "surfmeter_search_anomalies",
        "surfmeter_search_measurements",
      ].sort(),
    );
    expect(
      tools.filter(
        (tool) => tool._meta?.["anthropic/requiresUserInteraction"] === true,
      ),
    ).toEqual([]);

    const list = await protocolClient.callTool({
      name: "surfmeter_list_clients",
      arguments: { limit: 5 },
    });
    expect(list.structuredContent).toMatchObject({
      clients: [{ id: 1 }],
      pagination: { limit: 5, total: 1 },
    });

    const invalid = await protocolClient.callTool({
      name: "surfmeter_resolve_anomalies",
      arguments: { anomaly_ids: [] },
    });
    expect(invalid.isError).toBe(true);
    expect(requests).toHaveLength(1);

    const again = await connect("direct");
    expect(
      (await again.protocolClient.listTools()).tools.map((t) => t.name),
    ).toEqual(names);

    await again.protocolClient.close();
    await again.server.close();
    await protocolClient.close();
    await server.close();
  });

  it("reports validation errors without making an HTTP request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const server = createServer({
      apiEndpoint: "http://localhost:3001/client_admin_api/v1",
      apiKey: "client_admin-test",
      timeoutMs: 1_000,
    });
    const protocolClient = new Client({ name: "test", version: "1" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    const result = await protocolClient.callTool({
      name: "surfmeter_execute_write_action",
      arguments: {
        action_id: "surfmeter_resolve_anomalies",
        params: { anomaly_ids: [] },
      },
    });
    expect(result.isError).toBe(true);
    expect(result.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining("Invalid parameters"),
      }),
    );

    const mismatch = await protocolClient.callTool({
      name: "surfmeter_execute_read_action",
      arguments: {
        action_id: "surfmeter_disable_client",
        params: { id: 1 },
      },
    });
    expect(mismatch.isError).toBe(true);
    expect(mismatch.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining(
          "use surfmeter_execute_destructive_action",
        ),
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await protocolClient.close();
    await server.close();
  });

  it("paginates client lists while preserving single-client lookup", async () => {
    const clients = Array.from({ length: 45 }, (_, index) => ({
      id: index + 1,
      label: `client-${index + 1}`,
    }));
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      if (url.pathname.endsWith("/clients/7")) {
        return Response.json({ client: clients[6] });
      }
      return Response.json({ clients });
    });
    vi.stubGlobal("fetch", fetchMock);

    const server = createServer({
      apiEndpoint: "http://localhost:3001/client_admin_api/v1",
      apiKey: "client_admin-test",
      timeoutMs: 1_000,
    });
    const protocolClient = new Client({ name: "test", version: "1" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    const firstPage = await protocolClient.callTool({
      name: "surfmeter_get_clients",
      arguments: {},
    });
    expect(
      JSON.parse(
        firstPage.content[0]?.type === "text" ? firstPage.content[0].text : "",
      ),
    ).toMatchObject({
      clients: { length: 20 },
      pagination: {
        offset: 0,
        limit: 20,
        returned: 20,
        total: 45,
        has_more: true,
        next_offset: 20,
      },
    });

    const lastPage = await protocolClient.callTool({
      name: "surfmeter_execute_read_action",
      arguments: {
        action_id: "surfmeter_list_clients",
        params: { offset: 40, limit: 10 },
      },
    });
    expect(
      JSON.parse(
        lastPage.content[0]?.type === "text" ? lastPage.content[0].text : "",
      ),
    ).toMatchObject({
      clients: { length: 5 },
      pagination: {
        offset: 40,
        limit: 10,
        returned: 5,
        total: 45,
        has_more: false,
        next_offset: null,
      },
    });

    const newest = await protocolClient.callTool({
      name: "surfmeter_get_clients",
      arguments: { sort: "id", limit: 3, fields: ["label"] },
    });
    expect(newest.structuredContent).toMatchObject({
      clients: [
        { id: 45, label: "client-45" },
        { id: 44, label: "client-44" },
        { id: 43, label: "client-43" },
      ],
      pagination: { total: 45, next_offset: 3 },
    });

    const singleClient = await protocolClient.callTool({
      name: "surfmeter_get_clients",
      arguments: { id: 7 },
    });
    expect(
      JSON.parse(
        singleClient.content[0]?.type === "text"
          ? singleClient.content[0].text
          : "",
      ),
    ).toEqual({ client: { id: 7, label: "client-7" } });

    await protocolClient.close();
    await server.close();
  });

  it("paginates fleet health and bounds client status history", async () => {
    const healthStates = Array.from({ length: 35 }, (_, index) => ({
      client_id: index + 1,
      state: index < 30 ? "warning" : "healthy",
    }));
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      if (url.pathname.endsWith("/fleet_health")) {
        return Response.json({ client_health_states: healthStates });
      }
      if (url.pathname.endsWith("/clients/7/system_status_records")) {
        return Response.json({
          system_status_records: [{ id: 1, cpu_average_percent: 42 }],
        });
      }
      return Response.json({});
    });
    vi.stubGlobal("fetch", fetchMock);

    const server = createServer({
      apiEndpoint: "http://localhost:3001/client_admin_api/v1",
      apiKey: "client_admin-test",
      timeoutMs: 1_000,
    });
    const protocolClient = new Client({ name: "test", version: "1" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    const health = await protocolClient.callTool({
      name: "surfmeter_get_system_status",
      arguments: {
        resource: "fleet_health",
        state: "warning",
        offset: 20,
        limit: 10,
      },
    });
    expect(
      JSON.parse(
        health.content[0]?.type === "text" ? health.content[0].text : "",
      ),
    ).toMatchObject({
      client_health_states: { length: 10 },
      state_counts: { healthy: 5, warning: 30, critical: 0, unknown: 0 },
      pagination: {
        offset: 20,
        limit: 10,
        returned: 10,
        total: 30,
        unfiltered_total: 35,
        has_more: false,
        next_offset: null,
      },
    });

    const status = await protocolClient.callTool({
      name: "surfmeter_get_system_status",
      arguments: {
        resource: "client_status_records",
        client_id: 7,
        start_time: "2026-09-01T00:00:00Z",
        limit: 3,
      },
    });
    expect(status.isError).not.toBe(true);
    const statusUrl = new URL(
      fetchMock.mock.calls[1]?.[0] instanceof Request
        ? fetchMock.mock.calls[1][0].url
        : String(fetchMock.mock.calls[1]?.[0]),
    );
    expect(statusUrl.pathname).toMatch(/\/clients\/7\/system_status_records$/);
    expect(statusUrl.searchParams.get("start_time")).toBe(
      "2026-09-01T00:00:00Z",
    );
    expect(statusUrl.searchParams.get("limit")).toBe("3");

    const missingClient = await protocolClient.callTool({
      name: "surfmeter_get_system_status",
      arguments: { resource: "client_status_records" },
    });
    expect(missingClient.isError).toBe(true);
    expect(missingClient.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining("client_id is required"),
      }),
    );

    await protocolClient.close();
    await server.close();
  });

  it("forwards recently added server parameters and report routes", async () => {
    const requests: Array<{ body?: string; method: string; url: URL }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        requests.push({
          body: typeof init?.body === "string" ? init.body : undefined,
          method: init?.method ?? "GET",
          url,
        });
        return Response.json({});
      }),
    );

    const server = createServer({
      apiEndpoint: "http://localhost:3001/client_admin_api/v1",
      apiKey: "client_admin-test",
      timeoutMs: 1_000,
    });
    const protocolClient = new Client({ name: "test", version: "1" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    await protocolClient.callTool({
      name: "surfmeter_search_measurements",
      arguments: { body: { size: 0 }, index_scope: "gaming" },
    });
    await protocolClient.callTool({
      name: "surfmeter_get_system_status",
      arguments: {
        resource: "license_usage",
        extended: true,
        registration_key_id: 12,
      },
    });
    await protocolClient.callTool({
      name: "surfmeter_execute_read_action",
      arguments: {
        action_id: "surfmeter_get_lightweight_video_player_performance_report",
        params: { id: 1476 },
      },
    });
    await protocolClient.callTool({
      name: "surfmeter_execute_read_action",
      arguments: {
        action_id: "surfmeter_get_degraded_detection_config",
        params: {},
      },
    });

    expect(requests).toHaveLength(4);
    expect(requests[0]).toMatchObject({
      method: "POST",
      body: JSON.stringify({
        body: { size: 0 },
        index_scope: "gaming",
      }),
    });
    expect(requests[0]?.url.pathname).toMatch(/\/measurements\/search$/);
    expect(requests[1]?.url.pathname).toMatch(/\/license_usage$/);
    expect(requests[1]?.url.searchParams.get("extended")).toBe("true");
    expect(requests[1]?.url.searchParams.get("registration_key_id")).toBe("12");
    expect(requests[2]?.url.pathname).toMatch(
      /\/measurements\/1476\/lightweight_video_player_performance_report$/,
    );
    expect(requests[3]?.url.pathname).toMatch(
      /\/data_owner\/degraded_detection_config$/,
    );

    await protocolClient.close();
    await server.close();
  });
});

it.each([
  "catalog",
  "direct",
] as const)("reads public documentation without management credentials in %s", async (mode) => {
  const { protocolClient, server } = await connect(mode);
  const id = "/surfmeter-docs/reference/kpi/#stalling";
  const fetchDocs = vi.fn(async () =>
    Response.json([
      { id, title: "KPIs", heading: "Stalling", text: "Playback stalls" },
    ]),
  );
  vi.stubGlobal("fetch", fetchDocs);
  try {
    for (const name of ["surfmeter_search_docs", "surfmeter_read_docs"]) {
      const result = await protocolClient.callTool({
        name,
        arguments:
          name === "surfmeter_search_docs"
            ? { query: "stalling" }
            : { ids: [id] },
      });
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result.content)).toContain(
        "https://docs.aveq.info" + id,
      );
    }
    expect(fetchDocs).toHaveBeenCalledTimes(1);
    expect(fetchDocs).toHaveBeenCalledWith(
      "https://docs.aveq.info/surfmeter-docs/docs-index.json",
      { headers: {}, redirect: "error", signal: expect.any(AbortSignal) },
    );
  } finally {
    await protocolClient.close();
    await server.close();
  }
});
