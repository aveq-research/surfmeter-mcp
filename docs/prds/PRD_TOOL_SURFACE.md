# PRD: Tool surface and progressive discovery

**Status:** implemented on 2026-12-12 and released in 0.4.0, except the tool-selection measurement. The decisions are recorded under each change.

**Context:** Release 0.3.0 grew the internal action catalog from about 70 to about 125 actions. The server still advertises ten tools, about 7.7 KB of `tools/list` JSON. Hosts have meanwhile started to defer and search tools themselves, so our own search layer now stacks on top of theirs in some hosts. This PRD collects the research from December 2026 and proposes changes.

## Current design

The server registers three promoted actions as direct tools (`surfmeter_search_measurements`, `surfmeter_search_anomalies`, `surfmeter_update_client`). It adds two consolidated read tools (`surfmeter_get_clients`, `surfmeter_get_system_status`). Every other operation lives in an in-memory catalog that the model reaches through these tools:

- `surfmeter_search_actions`: keyword search over action names and descriptions
- `surfmeter_describe_action`: the JSON schema of one action
- `surfmeter_execute_read_action`, `surfmeter_execute_write_action`, `surfmeter_execute_destructive_action`: one executor per safety category, each with its own MCP annotations

Measured size of each advertised tool definition in 0.3.0, in bytes of JSON (after this PRD, catalog mode advertises nine tools and about 10.9 KB, because `surfmeter_search_actions` gained an `outputSchema` and the client tools gained sort and field parameters and longer parameter descriptions):

| Tool | Bytes |
| --- | --- |
| `surfmeter_search_measurements` | 1280 |
| `surfmeter_get_system_status` | 1090 |
| `surfmeter_update_client` | 896 |
| `surfmeter_search_anomalies` | 876 |
| `surfmeter_get_clients` | 772 |
| `surfmeter_search_actions` | 657 |
| `surfmeter_execute_destructive_action` | 598 |
| `surfmeter_execute_write_action` | 553 |
| `surfmeter_execute_read_action` | 542 |
| `surfmeter_describe_action` | 461 |
| Total | 7736 |

## State of practice

The research was done on 2026-12-12. Sources without a 2026 date are marked.

The MCP specification ([2026-07-28 revision](https://modelcontextprotocol.io/specification/2026-07-28/changelog)) has no tool grouping or tool search primitive. Its main points for us:

- Tool annotations are unchanged: `readOnlyHint`, `destructiveHint` (true by default), `idempotentHint`, `openWorldHint`. Hosts treat them as untrusted hints.
- `inputSchema` and `outputSchema` may use any JSON Schema 2020-12 keyword, and `structuredContent` may be any JSON value.
- `tools/list` still paginates. It now carries `ttlMs` and `cacheScope`, and servers should return tools in a deterministic order so that prompt caching works.
- The [Progressive Disclosure working group](https://modelcontextprotocol.io/community/working-groups/progressive-disclosure) is exploring grouping, tool search and code-mode extensions. It has not chosen a pattern.
- The [client best practices](https://modelcontextprotocol.io/docs/2026-07-28/develop/clients/client-best-practices) make progressive discovery the host's job, and prefer the model provider's native tool search.

Hosts:

- [Claude Code](https://code.claude.com/docs/en/mcp) defers all MCP tools by default. Only tool names and server instructions load at start. Instructions and upfront descriptions are cut at 4,096 characters. Results over 25k tokens or 50k characters are written to a file instead. `_meta["anthropic/alwaysLoad"]` loads a tool upfront. `_meta["anthropic/requiresUserInteraction"]` forces a prompt on every call and denies the call in non-interactive runs. `readOnlyHint` allows parallel calls. Tools still load upfront on some deployments, such as gateways that reject tool search.
- The [Claude API tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool) (tool version from November 2025) recommends keeping the three to five most used tools loaded, and notes that tool selection degrades past 30 to 50 tools.
- [OpenAI Responses](https://developers.openai.com/api/docs/guides/tools-tool-search) supports `tool_search` with `defer_loading` on MCP servers and recommends fewer than ten functions per namespace. ChatGPT developer mode treats tools without `readOnlyHint` as writes that need confirmation. This was seen in search snippets only.
- [Copilot CLI](https://docs.github.com/en/copilot/concepts/agents/copilot-cli/tool-search) searches tools above about 30 tools. VS Code caps tools at 128 and groups them into virtual tools.
- [Cursor](https://cursor.com/blog/dynamic-context-discovery) syncs tool descriptions to files and leaves context reduction to the agent.

Server-side precedent exists too. [Cloudflare](https://blog.cloudflare.com/code-mode-mcp/) covers more than 2,500 endpoints with two tools, `search` and `execute`. [GitHub](https://github.blog/changelog/2026-01-28-github-mcp-server-new-projects-tools-oauth-scope-filtering-and-new-features/) merged tools behind a method parameter.

## Assessment

The catalog pattern still makes sense. It protects hosts that load every tool upfront, where 125 direct tools would cost tokens and hurt tool selection. Splitting the executors by safety category is better than a single generic call tool.

In Claude Code, however, discovery is now done twice. Calling one catalog action can take four calls: the host's tool search, `surfmeter_search_actions`, `surfmeter_describe_action`, and the executor.

A known gap: in Claude Code, "don't ask again" on `surfmeter_execute_destructive_action` approves every destructive action at once. No documentation says that `destructiveHint` alone makes any host ask for confirmation.

## Proposed changes

### Fold describe into search

Return the full input schema in `surfmeter_search_actions` results, either for the top hits or behind a `detail: "names" | "full"` option. This removes one round trip per catalog action. `surfmeter_describe_action` can stay for compatibility or be dropped.

- [x] Add schema output to search results. `detail` defaults to `full`, which includes `input_schema` for every hit; `names` returns only parameter names. The default `limit` dropped from 8 to 5 to bound the result size.
- [x] Decide whether to keep `surfmeter_describe_action`. It was dropped; searching for the exact action ID always returns that action first, and a test checks this for every action.
- [x] Update server instructions, README and `test/mcp.test.ts`

### Load the key tools upfront

Mark `surfmeter_search_actions` and `surfmeter_execute_read_action` with `_meta["anthropic/alwaysLoad"]: true`, and perhaps one or two of the most used direct tools. Stay at five or fewer.

- [x] Choose the tools to load upfront. Catalog mode: `surfmeter_search_actions`, `surfmeter_execute_read_action`, `surfmeter_get_clients`, `surfmeter_search_measurements`. Direct mode: `surfmeter_list_clients`, `surfmeter_list_fleet_health`, `surfmeter_search_measurements`, `surfmeter_search_anomalies`.
- [x] Check that the SDK passes `_meta` through on tool registration. SDK 1.29 forwards it in `tools/list`, and the tests assert it.

### Protect the destructive executor

Set `_meta["anthropic/requiresUserInteraction"]: true` on `surfmeter_execute_destructive_action` so it cannot be approved once for all destructive actions. The cost is that destructive actions are denied in `-p` and `dontAsk` runs. Decide whether that is acceptable.

Related: decide whether fleet-wide config changes stay in the write executor. These are publishing and rolling back configs, assigning configs to clients or groups, and applying a preset as the default. They were put there because they can be undone, but they change what probes run.

- [x] Decide on `requiresUserInteraction`. It is set on the destructive executor in catalog mode. Direct mode does not set it, because per-tool permission rules already close the gap there, and it is the way to allow specific destructive actions in unattended runs.
- [x] Decide the category of publish, rollback, config assignment and preset application. They stay in the write executor.

### Optional direct mode

Add a setting such as `SURFMETER_TOOL_MODE=direct` that registers every catalog action as a real tool, keeping the current mode as the default. Hosts with native tool search would then get per-action annotations, per-tool permission rules, host-side schema validation, and parallel read calls. `register()` and `promotedActions` already support this. It would also let us measure both modes.

- [x] Add the setting and document which hosts benefit. Direct mode registers 129 tools (about 90 KB of `tools/list` JSON) and leaves out the search tool, the executors, and the two consolidated tools, whose granular actions are registered instead. That is above the 128-tool cap in VS Code.
- [ ] Measure tool selection and round trips in both modes

### Smaller improvements

- [x] Keep the server instructions under 4,096 characters, with search keywords first (Surfmeter, probes, clients, measurements, anomalies, configs, webhooks). There is one text per mode, about 1,150 and 900 characters.
- [x] Set all four annotation hints explicitly on every tool, including `idempotentHint` where true. PUT, PATCH, and DELETE actions are marked idempotent. `openWorldHint` is false on `surfmeter_search_actions`, which only reads the in-memory catalog.
- [x] Include parameter names in catalog search scoring, possibly with BM25-like weighting. Scoring is BM25F-style over name, parameter names, and description, with light stemming and prefix matches. A query that names only a resource ranks its list and get actions first, and results carry `total_matches`.
- [x] Add `outputSchema` and `structuredContent` to the direct tools. `structuredContent` is returned only for shapes the server builds itself: the search results, the client, fleet-health, and CSV pages, and `surfmeter_get_clients`. Pass-through API responses stay text-only, so large results are not sent twice. Only `surfmeter_search_actions` declares an `outputSchema`, because the SDK rejects results that do not match a declared schema.
- [x] Bound or summarize large text results, such as `surfmeter_export_license_usage_csv`, which returns unbounded CSV. The CSV export now pages by row (default 200, maximum 1,000) and repeats the header on every page. Its description warns that one page gives incomplete totals.
- [x] Keep `tools/list` order deterministic (it is static today). Registration order is fixed, and a test checks that two servers list the same order.

## Open questions

- Which hosts do our users actually run? If they are mostly Claude Code and the OpenAI Responses API, direct mode may become the better default.
- Should the advertised surface shrink further, for example by moving `surfmeter_update_client` into the catalog?

## Agent trials

On 2026-12-12, Claude Opus (medium effort) and Codex (ephemeral) each ran a read-only task set against a development server in both modes. All runs got the same answers. Their shared findings led to these follow-ups:

- Client lists gained `sort`, `order`, and `fields`. Without sorting, "the newest three clients" took 85 page calls in both Codex runs.
- Fleet-health results gained `state_counts`, which replaces four filtered calls.
- Parameter descriptions now repeat numeric ranges and defaults. Codex shows the model a signature without JSON Schema constraints, so both Codex runs only learned the client page limit from a validation error.
- Search ranks a resource's list and get actions first for resource-only queries; the query `webhook` had missed `surfmeter_list_webhooks`.
- The measurement and anomaly search descriptions name common fields, and the license tools describe their date parameters.
- 404 responses from the Surfmeter server leaked SQL in `details`. That is being fixed in the server repository.

A second pass with the same prompt took 7 to 12 calls per run instead of 19 to 102, with no errors. Its findings led to three more changes:

- `surfmeter_list_webhook_event_types` leaves out the sample payloads unless `include_samples` is true, which cuts the result from about 13 KB to about 1.5 KB.
- The license usage tools request the extended form by default, so license units, the billing figure, come back in one call.
- The `index_scope` description says that an omitted scope covers every measurement family but not `error_events`.
