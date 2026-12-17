import { describe, expect, it } from "vitest";

import { loadConfig, normalizeApiEndpoint } from "../src/config.js";

describe("configuration", () => {
  it("appends the management API path to a server origin", () => {
    expect(normalizeApiEndpoint("http://localhost:3001/")).toBe(
      "http://localhost:3001/client_admin_api/v1",
    );
  });

  it("preserves a complete endpoint and strips query data", () => {
    expect(
      normalizeApiEndpoint(
        "https://example.test/client_admin_api/v1/?ignored=true",
      ),
    ).toBe("https://example.test/client_admin_api/v1");
  });

  it("loads required variables without exposing the key in errors", () => {
    expect(
      loadConfig({
        API_ENDPOINT: "http://localhost:3001",
        API_KEY: "client_admin-secret",
        API_TIMEOUT_MS: "1500",
      }),
    ).toEqual({
      apiEndpoint: "http://localhost:3001/client_admin_api/v1",
      apiKey: "client_admin-secret",
      timeoutMs: 1500,
      toolMode: "catalog",
    });
  });

  it("selects the tool mode", () => {
    const base = { API_ENDPOINT: "http://localhost", API_KEY: "secret" };
    expect(loadConfig(base).toolMode).toBe("catalog");
    expect(
      loadConfig({ ...base, SURFMETER_TOOL_MODE: "catalog" }).toolMode,
    ).toBe("catalog");
    expect(
      loadConfig({ ...base, SURFMETER_TOOL_MODE: " Direct " }).toolMode,
    ).toBe("direct");
    expect(
      loadConfig({ ...base, SURFMETER_TOOL_MODE: "analytics" }).toolMode,
    ).toBe("analytics");
    expect(() => loadConfig({ ...base, SURFMETER_TOOL_MODE: "all" })).toThrow(
      "SURFMETER_TOOL_MODE",
    );
  });

  it("rejects missing and invalid configuration", () => {
    expect(() => loadConfig({})).toThrow("API_ENDPOINT");
    expect(() =>
      loadConfig({ API_ENDPOINT: "file:///tmp/api", API_KEY: "secret" }),
    ).toThrow("http or https");
    expect(() =>
      loadConfig({
        API_ENDPOINT: "http://localhost",
        API_KEY: "secret",
        API_TIMEOUT_MS: "0",
      }),
    ).toThrow("API_TIMEOUT_MS");
  });
});
