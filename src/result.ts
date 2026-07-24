import { SurfmeterApiError } from "./client.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export function successResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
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
