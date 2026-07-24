import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config.js";
import { createServer } from "../../src/server.js";

const enabled = Boolean(process.env.API_ENDPOINT && process.env.API_KEY);

describe.skipIf(!enabled)("localhost Surfmeter integration", () => {
  it("authenticates and reads version, clients, and measurement options", async () => {
    const server = createServer(loadConfig());
    const protocolClient = new Client({
      name: "surfmeter-local-integration",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      protocolClient.connect(clientTransport),
    ]);

    const calls = [
      ["surfmeter_get_system_status", { resource: "version" }],
      ["surfmeter_get_clients", {}],
      ["surfmeter_get_system_status", { resource: "measurement_options" }],
    ] as const;
    for (const [name, args] of calls) {
      const response = await protocolClient.callTool({
        name,
        arguments: args,
      });
      expect(response.isError, name).not.toBe(true);
      expect(response.content.length, name).toBeGreaterThan(0);
    }

    await protocolClient.close();
    await server.close();
  });
});
