# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Node.js 20+ and pnpm 10 are required.

- `pnpm install` — install dependencies
- `pnpm check` — type check without emitting
- `pnpm test` — run all vitest suites; the integration suites skip themselves when credentials are absent
- `pnpm vitest run test/mcp.test.ts` — run a single test file
- `pnpm vitest run -t "reports validation errors"` — run a single test by name
- `pnpm build` — compile to `build/` and mark `build/index.js` executable
- `pnpm test:all` — type check, test, and build together; run this before committing
- `pnpm format` / `pnpm format:check` — Biome formatting (only the formatter is enabled, there are no lint rules)

The integration tests need a reachable Surfmeter development server and send read-only requests only:

```bash
API_ENDPOINT=http://localhost:3001 \
API_KEY=client_admin-replace-me \
pnpm test:integration
```

Add `SURFMETER_FULL_INTEGRATION=1` to also run the extended pass that reads every collection, both search services, settings, and AI status.

## Architecture

Management tools wrap one HTTP API. The two documentation tools use a separate unauthenticated index in `documentation.ts`. Requests flow `index.ts` (stdio bootstrap) → `server.ts` (`McpServer` plus the host-facing instructions string) → `tools.ts` (schemas, safety categories, handlers) → `client.ts` (HTTP, `X-API-KEY`, error mapping) → `result.ts` (wrapping into `CallToolResult`).

`config.ts` turns `API_ENDPOINT` into a complete management endpoint: it appends `/client_admin_api/v1` unless the value already ends with it, so both a server origin and a full endpoint work. Handlers therefore pass bare paths such as `clients/7`.

`client.ts` handles both plain JSON and Elasticsearch NDJSON scroll responses, and raises `SurfmeterApiError` carrying the status and the parsed error body. `result.ts` converts thrown errors into `isError` tool results instead of protocol errors, so tool failures stay readable to the model.

### The action catalog

This is the central design decision. The management API has well over a hundred operations, but in the default catalog mode the server advertises only eleven MCP tools so that hosts do not have to load a huge tool definition. Everything else lives in an in-memory catalog that the model discovers at runtime. `SURFMETER_TOOL_MODE=direct` (parsed in `config.ts`, passed through `createServer()`) instead registers every catalog action as its own tool, for hosts that defer and search tools themselves.

Two registration functions in `tools.ts` control this:

- `register()` adds an action to the catalog. It also registers a live MCP tool when the action's name appears in the `promotedActions` set, or for every action in direct mode.
- `registerActive()` registers a live MCP tool without adding a catalog entry. It sets all four annotation hints and adds `_meta["anthropic/alwaysLoad"]` for the tools in `alwaysLoadTools`, which has one set per mode.

The eleven advertised tools in catalog mode are the five promoted actions plus the six created in `registerCatalogTools()`, which direct mode skips entirely. Two of those six, `surfmeter_get_clients` and `surfmeter_get_system_status`, are consolidated front ends over several catalog actions and have no catalog entry of their own; the granular versions such as `surfmeter_list_clients` and `surfmeter_get_version` remain reachable through the catalog.

Each action's `readOnly` and `destructive` flags derive its category — read, write, or destructive — and each category has its own executor tool with its own MCP annotations. The destructive executor also carries `_meta["anthropic/requiresUserInteraction"]`, so Claude Code cannot approve all destructive actions at once. `executeCatalogAction()` rejects a mismatch between the action's category and the executor used, and validates `params` against the action's Zod schema before any HTTP request happens.

`surfmeter_search_actions` ranks actions with a BM25F-style score over the action name, its parameter names, and its description (`createActionSearch()`), so an action's name and description text directly determine whether the model can find it. Results include each action's JSON input schema by default, which is why there is no separate describe tool.

### Adding an API operation

Register it in `registerSurfmeterTools()` with a description written for discovery, set `readOnly` and `destructive` correctly since these drive both the executor routing and the host's confirmation behavior, set `idempotent: true` on PUT, PATCH, and DELETE mutations, and add a case to `test/mutation-contract.test.ts` if it mutates. That table asserts the exact HTTP method and path of every mutation in order, and destructive actions must also be listed in its `destructiveActions` set. The table runs in both tool modes. Promoting an action to a live tool means adding it to `promotedActions` and updating the expected tool list in `test/mcp.test.ts`.

## Constraints

Stdout carries MCP protocol messages only. All diagnostics go to stderr through `console.error`.

The server reads its version from `package.json` through `src/version.ts`. Change it with `pnpm version <patch|minor|major> --no-git-tag-version` when releasing.

The project is ESM with `module: NodeNext`, so relative imports must carry a `.js` extension even when the source file is `.ts`. TypeScript runs with `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`; the last one means an optional property cannot be assigned an explicit `undefined`, which is why handlers spread objects rather than setting keys conditionally.

Magic-link and session endpoints are deliberately not exposed. They are browser authentication mechanisms and are unnecessary when the server already authenticates with a management API key.
