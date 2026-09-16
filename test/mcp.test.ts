import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createServer } from "../src/server.js";
import { packageVersion } from "../src/version.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Surfmeter MCP protocol surface", () => {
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
        "surfmeter_describe_action",
        "surfmeter_execute_destructive_action",
        "surfmeter_execute_read_action",
        "surfmeter_execute_write_action",
        "surfmeter_get_clients",
        "surfmeter_get_system_status",
        "surfmeter_search_actions",
        "surfmeter_search_anomalies",
        "surfmeter_search_measurements",
        "surfmeter_update_client",
      ].sort(),
    );
    expect(
      tools.tools.find((tool) => tool.name === "surfmeter_get_clients"),
    ).toMatchObject({
      annotations: { readOnlyHint: true, destructiveHint: false },
    });
    expect(
      tools.tools.find(
        (tool) => tool.name === "surfmeter_execute_destructive_action",
      ),
    ).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: true },
    });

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
    expect(search.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining('"id": "surfmeter_disable_client"'),
      }),
    );

    const description = await protocolClient.callTool({
      name: "surfmeter_describe_action",
      arguments: { action_id: "surfmeter_disable_client" },
    });
    expect(description.content).toContainEqual(
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining(
          '"executor": "surfmeter_execute_destructive_action"',
        ),
      }),
    );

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
