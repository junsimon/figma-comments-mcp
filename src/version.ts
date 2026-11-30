import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * The package version, read from package.json so there is one place to bump
 * on release. This module sits in src/ (tsx) or dist/ (built); package.json is
 * one level up from either.
 */
function readVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as {
    version: string;
  };
  return pkg.version;
}

export const VERSION = readVersion();
