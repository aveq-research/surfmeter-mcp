import { describe, expect, it, vi } from "vitest";
import {
  createAnalyticsTools,
  createDocumentationTools,
} from "../src/analytics.js";

const start = "2026-12-15T00:00:00Z",
  end = "2026-12-17T00:00:00Z";
const page = {
  measurementType: "video",
  timeRange: { start, end },
  filters: {
    clients: ["Alpha"],
    clientUuids: ["uuid"],
    tags: ["office"],
    subjects: ["Acorn"],
  },
};
const request = async (call: unknown) => call;

describe("read-only analytics", () => {
  it("only exposes the six shared reads and maps the lookup identifiers", async () => {
    const tools = createAnalyticsTools(request);
    const all = { ...tools, ...createDocumentationTools() };
    expect(Object.values(all)).toHaveLength(6);
    for (const [name, tool] of Object.entries(all)) {
      expect(tool.name).toBe(name);
      expect(tool.readOnly).toBe(true);
    }
    expect(
      await tools.surfmeter_get_measurement.handler({ id: "701" }),
    ).toEqual({ operation: "get_measurement", id: "701" });
    expect(
      await tools.surfmeter_get_anomaly.handler({ anomaly_id: "event::0" }),
    ).toEqual({ operation: "get_anomaly", anomaly_id: "event::0" });
    await expect(
      tools.surfmeter_get_measurement.handler({ id: "../clients" }),
    ).rejects.toThrow();
  });
  it("retains the page selection across retries and bounds documents", async () => {
    const search = createAnalyticsTools(request, page)
      .surfmeter_search_measurements.handler;
    const aggs = {
      average: { avg: { field: "statistic_values.initial_loading_delay" } },
    };
    const result = await search({ body: JSON.stringify({ aggs }) });
    expect(result).toMatchObject({
      operation: "search_measurements",
      params: {
        index_scope: "video",
        body: {
          size: 0,
          aggs,
          query: {
            bool: {
              filter: [
                { match_all: {} },
                { range: { "@timestamp": { gte: start, lte: end } } },
                { terms: { "client.label.keyword": ["Alpha"] } },
                { terms: { "client.uuid.keyword": ["uuid"] } },
                { terms: { "client.tags.keyword": ["office"] } },
                { terms: { "study.subject.keyword": ["Acorn"] } },
              ],
            },
          },
        },
      },
    });
    const retry = await search({
      body: { query: { match_all: {} } },
      size: 10,
    });
    expect(retry).toMatchObject({
      params: {
        body: {
          size: 10,
          _source: expect.arrayContaining(["id"]),
          query: {
            bool: {
              filter: expect.arrayContaining([
                { terms: { "client.uuid.keyword": ["uuid"] } },
              ]),
            },
          },
        },
      },
    });
  });
  it("uses explicit bounds, flat anomaly fields and sensible defaults", async () => {
    const range = {
      range: {
        "@timestamp": {
          gte: "2026-11-01T00:00:00Z",
          lt: "2026-12-01T00:00:00Z",
        },
      },
    };
    const result = await createAnalyticsTools(
      request,
      page,
    ).surfmeter_search_anomalies.handler({
      body: { query: { bool: { filter: [range] } } },
    });
    expect(JSON.stringify(result)).not.toContain(start);
    expect(result).toMatchObject({
      params: {
        body: {
          query: {
            bool: {
              filter: expect.arrayContaining([
                { terms: { "client_uuid.keyword": ["uuid"] } },
                { term: { "measurement_type.keyword": "VideoMeasurement" } },
              ]),
            },
          },
        },
      },
    });
    vi.useFakeTimers().setSystemTime(new Date(end));
    try {
      expect(
        JSON.stringify(
          await createAnalyticsTools(
            request,
          ).surfmeter_search_measurements.handler({ body: {} }),
        ),
      ).toContain("2026-12-10");
    } finally {
      vi.useRealTimers();
    }
  });
  it("supports bounded batch lookups outside the default time window", async () => {
    const tools = createAnalyticsTools(request);
    const result = await tools.surfmeter_search_measurements.handler({
      body: { query: { terms: { id: [701, 702, 799] } } },
    });
    expect(result).toMatchObject({
      params: {
        body: {
          size: 3,
          query: { bool: { filter: [{ terms: { id: [701, 702, 799] } }] } },
        },
      },
    });
  });
  it("interprets _source true as the permitted summary for each family", async () => {
    const tools = createAnalyticsTools(request, page);
    for (const search of [
      tools.surfmeter_search_measurements,
      tools.surfmeter_search_anomalies,
    ]) {
      const defaults = await search.handler({ body: { size: 1 } });
      expect(
        await search.handler({ body: { _source: true }, size: 1 }),
      ).toEqual(defaults);
      expect(
        await search.handler({ body: { _source: false, source_only: true } }),
      ).toMatchObject({
        params: { source_only: true, body: { _source: false } },
      });
    }
  });

  it("preserves percentiles, selection and time range for equivalent search options", async () => {
    const search = createAnalyticsTools(request, page)
      .surfmeter_search_measurements.handler;
    const body = {
      query: { range: { "@timestamp": { gte: start, lte: end } } },
      aggs: {
        by_service: {
          terms: { field: "study.subject.keyword", size: 50 },
          aggs: {
            mos: {
              percentiles: {
                field: "statistic_values.p1203_overall_mos",
                percents: [25, 50, 75],
              },
            },
          },
        },
      },
    };
    const expected = await search({ body, index_scope: "video", size: 0 });
    expect(expected).toMatchObject({
      params: { body: { aggs: body.aggs, size: 0 } },
    });
    expect(expected).not.toHaveProperty("params.source_only");
    const nested = { ...body, size: 0, index_scope: "video" };
    for (const input of [
      { body: nested, source_only: true },
      { body: { ...nested, source_only: true } },
      { body: JSON.stringify(nested), index_scope: "video", size: 0 },
    ])
      expect(await search(input)).toEqual(expected);
  });

  it("supports nested terms, percentiles and time buckets", async () => {
    const aggs = {
      days: {
        date_histogram: { field: "@timestamp", calendar_interval: "day" },
        aggs: {
          byClient: {
            terms: { field: "client.label.keyword", size: 5 },
            aggs: {
              p: {
                percentiles: {
                  field: "statistic_values.avg_rtt",
                  percents: [50, 95],
                },
              },
            },
          },
        },
      },
    };
    expect(
      await createAnalyticsTools(
        request,
        page,
      ).surfmeter_search_measurements.handler({ body: { aggs } }),
    ).toMatchObject({ params: { body: { aggs } } });
  });
  it("rejects unsafe or excessive requests without contacting the backend", async () => {
    const send = vi.fn();
    const search = createAnalyticsTools(send, page)
      .surfmeter_search_measurements.handler;
    for (const input of [
      { body: {}, scroll: "1m" },
      { body: {}, from: 1 },
      { body: {}, index_scope: "network" },
      { body: { index_scope: "network" } },
      { body: { index_scope: "bogus" } },
      { body: { index_scope: "network" }, index_scope: "video" },
      { body: { source_only: true }, source_only: false },
      { body: { source_only: "true" } },
      { body: { size: 101 } },
      { body: { size: 1 }, size: 2 },
      { body: '{"query":{"script":{"script":"1"}}}' },
      { body: { query: { terms: { id: Array(11).fill(1) } } } },
      { body: { query: { terms: { id: { index: "other" } } } } },
      { body: { _source: ["*"] } },
      { body: { _source: ["raw_payload"] } },
      { body: { aggs: { all: { global: {} } } } },
      { body: { aggs: { a: { avg: { script: "1" } } } } },
      {
        body: {
          aggs: {
            a: {
              terms: { field: "id", size: 100 },
              aggs: { b: { terms: { field: "id", size: 100 } } },
            },
          },
        },
      },
      { body: { query: { range: { "@timestamp": { gte: end, lt: start } } } } },
    ])
      await expect(search(input)).rejects.toThrow();
    await expect(
      createAnalyticsTools(send).surfmeter_search_anomalies.handler({
        body: { index_scope: "video" },
      }),
    ).rejects.toThrow("index_scope");
    expect(send).not.toHaveBeenCalled();
  });
  it("leaves management searches unchanged", async () => {
    const params = {
      body: { query: { match_all: {} } },
      from: 200,
      size: 200,
      scroll: "1m",
    };
    expect(
      await createAnalyticsTools(
        request,
        "management",
      ).surfmeter_search_measurements.handler(params),
    ).toEqual({ operation: "search_measurements", params });
  });
});
