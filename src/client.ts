import type { SurfmeterConfig } from "./config.js";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type QueryValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly (string | number | boolean)[];

export interface ApiRequest {
  method?: HttpMethod;
  path: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
}

export interface ApiResponse {
  data: unknown;
  contentType: string;
  status: number;
}

export class SurfmeterApiError extends Error {
  readonly status: number;
  readonly details: unknown;

  constructor(status: number, message: string, details: unknown) {
    super(`Surfmeter API request failed (${status}): ${message}`);
    this.name = "SurfmeterApiError";
    this.status = status;
    this.details = details;
  }
}

function addQuery(url: URL, query: Record<string, QueryValue>): void {
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        url.searchParams.append(key, String(entry));
      }
    } else {
      url.searchParams.set(key, String(value));
    }
  }
}

function messageFromError(data: unknown, fallback: string): string {
  if (typeof data === "object" && data !== null) {
    const object = data as Record<string, unknown>;
    for (const key of ["message", "error"]) {
      if (typeof object[key] === "string" && object[key].length > 0) {
        return object[key];
      }
    }
  }
  return fallback;
}

function parseNdjson(text: string): unknown[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as unknown);
}

async function parseResponse(response: Response): Promise<unknown> {
  if (response.status === 204) {
    return {};
  }

  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (text.length === 0) {
    return {};
  }
  if (contentType.includes("application/x-ndjson")) {
    return parseNdjson(text);
  }
  if (contentType.includes("json")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error("Surfmeter API returned invalid JSON");
    }
  }
  return text;
}

export class SurfmeterClient {
  constructor(
    private readonly config: SurfmeterConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async request(request: ApiRequest): Promise<ApiResponse> {
    const url = new URL(
      `${this.config.apiEndpoint}/${request.path.replace(/^\/+/, "")}`,
    );
    if (request.query) {
      addQuery(url, request.query);
    }

    const method = request.method ?? "GET";
    const body =
      request.body === undefined ? {} : { body: JSON.stringify(request.body) };
    const response = await this.fetchImpl(url, {
      method,
      headers: {
        Accept: "application/json, application/x-ndjson, text/plain",
        "X-API-KEY": this.config.apiKey,
        ...(request.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      ...body,
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });

    const data = await parseResponse(response);
    if (!response.ok) {
      throw new SurfmeterApiError(
        response.status,
        messageFromError(data, response.statusText),
        data,
      );
    }

    return {
      data,
      contentType: response.headers.get("content-type") ?? "",
      status: response.status,
    };
  }
}
