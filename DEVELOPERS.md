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

The protocol tests build the server in both tool modes. `test/mutation-contract.test.ts` runs its table through the executors in catalog mode and through the per-action tools in direct mode.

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

An opt-in write contract pass requires an organization-admin key. It writes the currently stored detection settings and client notification preferences back unchanged, so it exercises authorization and request contracts without changing their effective values. Use it only against a development server:

```bash
API_ENDPOINT=http://localhost:3001 \
API_KEY=client_admin-replace-me \
SURFMETER_FULL_INTEGRATION=1 \
SURFMETER_WRITE_INTEGRATION=1 \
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

## Publishing

The `publish.yml` GitHub Actions workflow publishes the package to npm through OIDC. It does not use an npm access token.

Before publishing:

- Set a new version with `pnpm version patch --no-git-tag-version`. Replace `patch` with `minor` or `major` when appropriate. The server reads this version from `package.json` at runtime.
- Run `pnpm test:all`.
- Commit and push the release changes to `master`.

To publish from the GitHub website:

1. Open the repository's **Actions** tab.
2. Select **Publish package**.
3. Select **Run workflow**.
4. Choose the `master` branch and confirm **Run workflow**.

To publish with the GitHub CLI:

```bash
gh workflow run publish.yml --ref master
```

List recent publishing runs:

```bash
gh run list --workflow publish.yml
```

The workflow installs the locked dependencies, runs the complete release checks, builds the package, and publishes the version from `package.json` with the npm `latest` tag.
