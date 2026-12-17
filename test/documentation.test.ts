import { afterEach, expect, it, vi } from "vitest";
import { createDocumentation } from "../src/documentation.js";

const page = {
  id: "/surfmeter-docs/surfmeter-automator/setup/",
  title: "Setup",
  heading: "Setup",
  text: "Install the daemon",
};
const legacy = {
  ...page,
  id: "/surfmeter-docs/surfmeter-automator/1.x/setup/",
  text: "Install using cron",
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("filters versions and reads multiple sections in the requested order", async () => {
  vi.stubGlobal("fetch", async () => Response.json([legacy, page]));
  const docs = createDocumentation();
  expect((await docs.search({ query: "setup" })).map((r) => r.id)).toEqual([
    page.id,
  ]);
  expect(await docs.search({ query: "setup 1.x" })).toHaveLength(2);
  expect((await docs.search({ query: "setup", version: "1.x" }))[0]?.text).toBe(
    legacy.text,
  );
  expect(
    await docs.read({ ids: [page.id, legacy.id, "https://example.com"] }),
  ).toMatchObject([
    { text: page.text, next_offset: null },
    { text: legacy.text },
    { error: expect.any(String) },
  ]);
});

it("shares downloads, continues long sections and revalidates the cached index", async () => {
  vi.useFakeTimers();
  const fetchDocs = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json([{ ...page, text: "a".repeat(1200) + "tail" }], {
        headers: { etag: '"v1"' },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 304 }));
  vi.stubGlobal("fetch", fetchDocs);
  const docs = createDocumentation();
  const [hits] = await Promise.all([
    docs.search({ query: "setup" }),
    docs.read({ ids: [page.id] }),
  ]);
  expect(hits[0]?.next_offset).toBe(1200);
  expect(fetchDocs).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(3600001);
  expect(await docs.read({ ids: [page.id], offset: 1200 })).toMatchObject([
    { text: "tail", next_offset: null },
  ]);
  expect(fetchDocs).toHaveBeenLastCalledWith(
    expect.any(String),
    expect.objectContaining({ headers: { "If-None-Match": '"v1"' } }),
  );
});
it("retries after an unavailable index", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json([page])),
  );
  const docs = createDocumentation();
  await expect(docs.search({ query: "setup" })).rejects.toThrow("404");
  expect(await docs.search({ query: "setup" })).toHaveLength(1);
});

it("finds inflected terms in release notes separately from KPI definitions", async () => {
  const fix = {
    ...page,
    id: "/surfmeter-docs/mobile/changelog-ios/#v2",
    title: "iOS changelog",
    heading: "v2",
    text: "Fix inflated stalling time",
  };
  vi.stubGlobal("fetch", async () =>
    Response.json([{ ...page, heading: "Stall fixes" }, fix]),
  );
  expect(
    await createDocumentation().search({
      query: "stall fixes",
      releases: true,
    }),
  ).toMatchObject([{ id: fix.id, text: fix.text }]);
});
