import { readFileSync } from "node:fs";

const manifestPath = new URL("../package.json", import.meta.url);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
  version?: unknown;
};

if (typeof manifest.version !== "string") {
  throw new TypeError("package.json must contain a string version");
}

export const packageVersion = manifest.version;
