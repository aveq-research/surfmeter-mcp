# Developing the Surfmeter MCP Server

This guide covers contributor setup, implementation details, and testing. For user-facing configuration and the tool catalog, see [README.md](README.md).

## Setup

Install Node.js 20 or newer and pnpm 10, then install the project dependencies:

```bash
pnpm install
```

Copy `.env.example` to `.env` when you need environment variables for manual development. Do not commit real API keys.

## Build and checks

Build the executable:

```bash
pnpm build
```

Run formatting and type checks, tests, and the build together:

```bash
pnpm test:all
```

The server follows the current [MCP TypeScript server guide](https://modelcontextprotocol.io/docs/develop/build-server). It communicates over stdio, writes protocol messages only to stdout, and sends startup and fatal diagnostics to stderr.

## Unit and protocol tests

Run the isolated unit and MCP protocol tests:

```bash
pnpm test
```

## Integration tests

The integration tests expect a development Surfmeter instance and use read-only requests:

```bash
API_ENDPOINT=http://localhost:3001 \
API_KEY=client_admin-replace-me \
pnpm test:integration
```

The suite invokes the compiled-equivalent MCP tool layer through an in-memory MCP transport. It reads the version, clients, and measurement options through the consolidated interface.

An extended read-only contract pass covers every collection, the Elasticsearch search services, settings, and AI status and usage:

```bash
API_ENDPOINT=http://localhost:3001 \
API_KEY=client_admin-replace-me \
SURFMETER_FULL_INTEGRATION=1 \
pnpm test:integration
```

## Formatting

Format all supported files with Biome:

```bash
pnpm format
```

Check formatting without changing files:

```bash
pnpm format:check
```
