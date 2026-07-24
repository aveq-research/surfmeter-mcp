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
});
