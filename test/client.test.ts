import { describe, expect, it, vi } from "vitest";

import { SurfmeterApiError, SurfmeterClient } from "../src/client.js";

const config = {
  apiEndpoint: "https://surfmeter.example/client_admin_api/v1",
  apiKey: "client_admin-secret",
  timeoutMs: 1_000,
};

describe("SurfmeterClient", () => {
  it("sends authentication, query parameters, and JSON bodies", async () => {
    const fetchMock = vi.fn(async () => Response.json({ client: { id: 7 } }));
    const client = new SurfmeterClient(config, fetchMock as typeof fetch);

    await expect(
      client.request({
        method: "PUT",
        path: "clients/7",
        query: { tags: ["a", "b"], enabled: true },
        body: { label: "probe-7" },
      }),
    ).resolves.toMatchObject({ data: { client: { id: 7 } }, status: 200 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("tags=a&tags=b&enabled=true");
    expect(init?.headers).toMatchObject({
      Accept: expect.stringContaining("application/json"),
      "Content-Type": "application/json",
      "X-API-KEY": "client_admin-secret",
    });
    expect(init?.body).toBe('{"label":"probe-7"}');
  });

  it("parses NDJSON scroll responses", async () => {
    const response = new Response('{"id":1}\n{"id":2}\n', {
      headers: { "content-type": "application/x-ndjson" },
    });
    const client = new SurfmeterClient(
      config,
      vi.fn(async () => response) as typeof fetch,
    );

    await expect(
      client.request({ path: "measurements/search" }),
    ).resolves.toMatchObject({ data: [{ id: 1 }, { id: 2 }] });
  });

  it("returns structured API failures without leaking credentials", async () => {
    const client = new SurfmeterClient(
      config,
      vi.fn(async () =>
        Response.json(
          { message: "Invalid record", errors: { label: ["taken"] } },
          { status: 422 },
        ),
      ) as typeof fetch,
    );

    const failure = client.request({ path: "clients/7" });
    await expect(failure).rejects.toBeInstanceOf(SurfmeterApiError);
    await expect(failure).rejects.not.toThrow("client_admin-secret");
  });
});
