export type ToolMode = "catalog" | "direct" | "analytics";

export interface SurfmeterConfig {
  apiEndpoint: string;
  apiKey: string;
  timeoutMs: number;
  /** How actions are advertised; defaults to "catalog" when omitted. */
  toolMode?: ToolMode;
}

const API_PATH = "/client_admin_api/v1";

export function normalizeApiEndpoint(value: string): string {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error("API_ENDPOINT must be an absolute HTTP(S) URL");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("API_ENDPOINT must use http or https");
  }

  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "");

  if (!url.pathname.endsWith(API_PATH)) {
    url.pathname = `${url.pathname}${API_PATH}`.replace(/\/+/g, "/");
  }

  return url.toString().replace(/\/$/, "");
}

function parseTimeout(value: string | undefined): number {
  if (value === undefined) {
    return 30_000;
  }

  const timeout = Number(value);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300_000) {
    throw new Error("API_TIMEOUT_MS must be an integer between 1 and 300000");
  }
  return timeout;
}

function parseToolMode(value: string | undefined): ToolMode {
  const mode = value?.trim().toLowerCase();
  if (mode === undefined || mode === "" || mode === "catalog") {
    return "catalog";
  }
  if (mode === "direct" || mode === "analytics") {
    return mode;
  }
  throw new Error("SURFMETER_TOOL_MODE must be catalog, direct or analytics");
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
): SurfmeterConfig {
  const endpoint = env.API_ENDPOINT?.trim();
  const apiKey = env.API_KEY?.trim();

  if (!endpoint) {
    throw new Error("Missing required environment variable API_ENDPOINT");
  }
  if (!apiKey) {
    throw new Error("Missing required environment variable API_KEY");
  }

  return {
    apiEndpoint: normalizeApiEndpoint(endpoint),
    apiKey,
    timeoutMs: parseTimeout(env.API_TIMEOUT_MS),
    toolMode: parseToolMode(env.SURFMETER_TOOL_MODE),
  };
}
