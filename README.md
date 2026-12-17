# Surfmeter MCP Server

A Model Context Protocol server for the AVEQ Surfmeter management API and public documentation. It exposes typed tools for clients, measurements, anomalies, groups, ISPs, users, keys, capabilities, probe configurations, webhooks, settings, license usage, software downloads, and the built-in AI assistant.

## Requirements

- Node.js 20 or newer
- A Surfmeter management API key beginning with `client_admin-`
- A reachable Surfmeter server

## Installation

Install the MCP server globally:

```bash
pnpm add --global @aveq-research/surfmeter-mcp
```

## Configuration

The server requires two environment variables:

- `API_ENDPOINT`: Either the Surfmeter server origin, such as `https://surfmeter-server.demo-analytics.aveq.info`, or the complete management endpoint, such as `https://surfmeter-server.demo-analytics.aveq.info/client_admin_api/v1`.
- `API_KEY`: A Surfmeter management API key. It is sent in the `X-API-KEY` request header.
- `API_TIMEOUT_MS`: Optional request timeout in milliseconds. The default is 30000.
- `SURFMETER_TOOL_MODE`: Optional, `catalog` (the default), `direct` or `analytics`. See [Tool surface](#tool-surface).

Do not put a real key in source control. `.env` is ignored, but MCP clients should normally inject the values through their server configuration.

## MCP client configuration

Configure your MCP client to launch the installed `surfmeter-mcp` executable:

```json
{
  "mcpServers": {
    "surfmeter": {
      "command": "surfmeter-mcp",
      "env": {
        "API_ENDPOINT": "https://surfmeter-server.demo-analytics.aveq.info",
        "API_KEY": "client_admin-replace-me"
      }
    }
  }
}
```

## Tool surface

All modes support documentation search. Set `SURFMETER_TOOL_MODE` to choose which management tools the host sees.

### Public documentation

Ask about a KPI definition, supported platforms or a configuration option. The first documentation request downloads the public index from `https://docs.aveq.info/surfmeter-docs/docs-index.json`. The process caches it in memory for an hour. Searches run locally. Neither your search terms nor the management API key go to the documentation site.

Search defaults to current Automator documentation. Use `version: "1.x"` for legacy Automator or `version: "all"` for comparisons. For a version-specific fix, set `releases: true` and include the platform in the query. Use the returned URL to check the source.

Node.js applications can import the documentation tools directly. This entry point needs no management API credentials and starts no MCP transport. Reuse one instance to share the cache across requests.

```js
import { createDocumentation } from "@aveq-research/surfmeter-mcp/documentation";

const docs = createDocumentation();
const matches = await docs.search({ query: "initial loading delay" });
if (matches.length) {
  const sections = await docs.read({ ids: [matches[0].id] });
  console.log(sections);
}
```

The same module exports `searchSchema`, `readSchema`, `searchDescription`, `readDescription` and `docsGuidance` for tool adapters. Validate model inputs with the schemas before calling the functions.

### Read-only analytics mode

Set `SURFMETER_TOOL_MODE=analytics` to expose exactly six tools. The host can search and read public documentation, search measurements and anomalies, and get a single measurement or anomaly by ID. There are no catalog executors. The configured API key still determines which data the server can read. Use a viewer account for this mode.

A search defaults to the last seven days. For a different period, include a complete ISO 8601 range on `@timestamp` in the query or a top-level bool filter. A simple `terms` lookup on `id` or `anomaly_id.keyword` accepts up to ten IDs and omits the default time window. Use numeric measurement IDs and public anomaly IDs. Search results are limited to 100 hits. Use `size: 0` for aggregations. The supported bucket types are `terms` and `date_histogram`. Use smaller intervals of time or fewer buckets when a request exceeds the aggregation budget. Scripts, scroll and arbitrary index names are unavailable.

Put the Elasticsearch query in `body`. You can supply `size`, `source_only` and the measurement-only `index_scope` alongside `body` or inside it. If you supply an option twice, both values must agree. Omitting `_source` or setting it to `true` returns the permitted summary fields. Use an ID lookup for a complete record. `source_only` applies to hit lists. Searches with aggregations always retain the aggregation results.

Node.js applications can import `createAnalyticsTools` and `createDocumentationTools` from `@aveq-research/surfmeter-mcp/analytics`. Pass an authenticated, request-scoped function to `createAnalyticsTools(request, context)`. It receives a typed `AnalyticsRequest` with the operation and validated arguments. Keep user credentials outside model inputs. The optional context supplies a time range, measurement family, client labels, UUIDs, tags and subjects. Use one documentation instance per process for caching. The existing catalog and direct modes select the full management search interface.

### Catalog mode

Catalog mode is the default. The server advertises eleven tools. Seven are available directly.

- `surfmeter_search_docs` searches public documentation by keyword and returns excerpts with citation URLs.
- `surfmeter_read_docs` reads up to five sections by ID and returns a continuation offset for long sections.
- `surfmeter_get_clients`: list a bounded page of clients or get one client
- `surfmeter_update_client`: update client labels, tags, or groups
- `surfmeter_search_measurements`: query and aggregate measurements
- `surfmeter_search_anomalies`: query and aggregate anomaly episodes
- `surfmeter_get_system_status`: read server metadata, license usage, fleet health, client status history, detection thresholds, or AI status

The complete management API remains available through a searchable internal action catalog:

- `surfmeter_search_actions`: find operations from a natural-language intent or an exact action ID
- `surfmeter_execute_read_action`: execute discovered read-only operations
- `surfmeter_execute_write_action`: execute discovered non-destructive mutations
- `surfmeter_execute_destructive_action`: execute deletes, revocations, merges, and client disabling

For example:

```json
{
  "query": "create a registration key",
  "category": "write"
}
```

Each result carries the action ID, its safety category, the executor to call, and its `input_schema`, and `total_matches` tells whether a higher `limit` would show more. A query that names only a resource, such as `webhooks`, ranks that resource's list and get actions first. Pass `detail: "names"` to get only parameter names, which is cheaper when browsing. Then pass the selected action to the executor:

```json
{
  "action_id": "surfmeter_create_registration_key",
  "params": {
    "comment": "Video probes",
    "capability_id": 12
  }
}
```

The server validates `params` against the selected action's internal Zod schema. It rejects action/executor category mismatches. Read, write, and destructive executors have separate MCP annotations so compatible hosts can apply the correct confirmation behavior.

`surfmeter_describe_action` was removed after 0.3.0, because search results now include each action's schema. Search for the exact action ID to get one action's schema.

The internal catalog covers clients and their config assignments, notification preferences, fleet and system health, groups, ISP contracts, ISPs, users, API keys, registration keys, capabilities, measurements and their client reports and traceroute hop details, anomalies, tuning overrides, settings, detection and KPI thresholds, outgoing webhooks and their deliveries, probe configuration (study descriptions, service credentials, measurement and schedule configs, and presets), license usage and its CSV export, software downloads, and Surfmeter's built-in AI assistant.

Client list responses default to 20 records and accept `offset` and `limit` (maximum 25). They include `total`, `returned`, `has_more`, and `next_offset` under `pagination`. Pass `next_offset` as the next call's `offset`; a null value marks the final page. Pass `sort` (`id`, `label`, `created_at`, `updated_at`, `last_seen_at`, or `last_measurement_at`) and `order` to sort the whole list before paging, for example to find the newest clients in one call; empty values sort last. Pass `fields` to return only some top-level fields, since full client records embed the registration key and delivered configs. Single-client lookup with `id` is unchanged.

Fleet-health responses carry `state_counts` for the whole fleet, so a per-state summary needs one call. They use the same bounded pagination and can be filtered by `healthy`, `warning`, `critical`, or `unknown` state. Entries carry a `stale` flag when the client has not reported within `stale_after_minutes`. Per-client system-status history defaults to 20 records and accepts a maximum of 100, with optional `start_time` and `end_time` filters.

The license usage CSV export returns 200 rows per page by default (at most 1,000), with the header repeated on every page. A single page is incomplete whenever `pagination.has_more` is true, so follow `next_offset` before summing usage, or use `surfmeter_get_license_usage` for aggregated totals.

License usage includes license units, the billing figure, by default; pass `extended: false` for unique client counts only. Webhook event types leave out their sample payloads unless `include_samples` is true.

Configuration previews always mask credentials, because the MCP server never requests revealed passwords. Magic-link and session endpoints are intentionally not exposed. They are browser authentication mechanisms and are neither needed nor appropriate when the MCP server already authenticates with a management API key.

### Direct mode

With `SURFMETER_TOOL_MODE=direct`, every catalog action is registered as its own MCP tool, including both documentation tools. Direct mode omits `surfmeter_search_actions`, the executors and the two consolidated tools (`surfmeter_get_clients`, `surfmeter_get_system_status`).

Direct mode suits hosts that defer and search tools themselves, such as Claude Code and the OpenAI Responses API with tool search. They then get per-action annotations, per-tool permission rules, host-side schema validation, and parallel read calls, and the model needs fewer round trips per operation. Hosts that load every tool upfront pay for every definition in each request, and VS Code caps a session at 128 tools, so keep catalog mode there.

### Host hints

Some tools carry `_meta` hints for Claude Code:

- `anthropic/alwaysLoad` loads a tool upfront even when the host defers MCP tools. In catalog mode these are `surfmeter_search_actions`, `surfmeter_execute_read_action`, `surfmeter_get_clients`, and `surfmeter_search_measurements`. In direct mode they are `surfmeter_list_clients`, `surfmeter_list_fleet_health`, `surfmeter_search_measurements`, and `surfmeter_search_anomalies`.
- `anthropic/requiresUserInteraction` is set on `surfmeter_execute_destructive_action`. Claude Code asks for every destructive call, so approving one cannot approve all of them. The same hint makes Claude Code deny destructive actions in non-interactive runs (`-p`, `dontAsk`). Unattended runs that must make destructive changes can use direct mode and allow the specific tools by name.

Every tool sets all four MCP annotation hints explicitly. Numeric ranges and defaults are repeated in parameter descriptions, because some hosts show the model a signature without the JSON Schema constraints. Search results, client and fleet-health pages, and CSV export pages are also returned as `structuredContent` when they come from their own tool rather than an executor; all other results are text only.

## Elasticsearch searches

`surfmeter_search_measurements` and `surfmeter_search_anomalies` accept Elasticsearch Query DSL under `body`.

Measurement searches also accept `index_scope` with `web`, `video`, `network`, `speedtest`, `conferencing`, `gaming`, or `error_events` (player errors of client-analytics sessions) to avoid searching unrelated index families.

Supplementary P.1203, web network-performance, and Lightweight Video Player reports use the parent measurement's numeric `id` field. Do not pass the subtype fields such as `video_measurement_id` or `web_measurement_id`.

Use `.keyword` for exact matching, aggregations, and sorting on text fields:

```json
{
  "body": {
    "size": 0,
    "query": {
      "term": {
        "type.keyword": "VideoMeasurement"
      }
    },
    "aggs": {
      "by_client": {
        "terms": {
          "field": "client.label.keyword"
        }
      }
    }
  }
}
```

The server parses normal JSON and Elasticsearch NDJSON scroll responses. Prefer server-side filtering and aggregation to downloading and filtering large datasets in the agent.

## Agent skill

The companion [Surfmeter skills repository](https://github.com/aveq-research/surfmeter-skills) teaches compatible coding agents how to invoke the API directly, and how to construct Elasticsearch requests.
Skills are orthogonal to MCP servers. You may choose to not load an MCP server's heavy tool definition in all sessions; skills are a good, lightweight alternative to that.

## Development

See [DEVELOPERS.md](DEVELOPERS.md) for contributor setup, build instructions, implementation notes, and testing.
