import assert from "node:assert/strict";
import {
  createDocumentation,
  docsGuidance,
  readDescription,
  readSchema,
  searchDescription,
  searchSchema,
} from "@aveq-research/surfmeter-mcp/documentation";

const docs = createDocumentation();
assert.equal(typeof docs.search, "function");
assert.equal(typeof docs.read, "function");
assert.ok(searchDescription && readDescription && docsGuidance);
searchSchema.parse({ query: "initial loading delay" });
readSchema.parse({
  ids: ["/surfmeter-docs/reference/statistic-values/#initial-loading-delay"],
});
