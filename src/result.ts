import { SurfmeterApiError } from "./client.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Wrap a handler's return value. With structured=true, a JSON object result is
 * also returned as structuredContent; the text block repeats it for hosts that
 * only read content. Pass-through API responses stay text-only so that large
 * results are not sent twice.
 */
export function successResult(
  data: unknown,
  structured = false,
): CallToolResult {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
    ...(structured && isJsonObject(data) ? { structuredContent: data } : {}),
  };
}

export function errorResult(error: unknown): CallToolResult {
  const message =
    error instanceof Error ? error.message : "Unknown Surfmeter MCP error";
  const details =
    error instanceof SurfmeterApiError ? error.details : undefined;

  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text:
          details === undefined
            ? message
            : `${message}\n${JSON.stringify(details, null, 2)}`,
      },
    ],
  };
}
