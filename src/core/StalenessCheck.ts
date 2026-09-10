import * as fs from "node:fs";
import * as path from "node:path";
import { resolveProjectSourceDirectories } from "./ProjectDiscovery";

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", ".git"]);

export interface StalenessInfo {
  stale: boolean;
  reason?: string;
}

/**
 * Detects whether the generated context is out of sync, which otherwise
 * silently misleads anyone (human or AI) reading the graph. Two independent
 * causes are checked, both observed in practice:
 *
 * 1. A sibling `.toon` file (e.g. react_hooks.toon) was hand-enriched or
 *    pasted from Copilot Chat without going through "Enrich Context", so
 *    index.toon — the only file the graph reads — never picked it up.
 * 2. Source code changed after the last scan/update, so the structure
 *    itself (new hooks, routes, relationships) is missing entirely.
 */
export function checkContextStaleness(
  rootDir: string,
  contextDir: string,
  scanDirectories: string[],
): StalenessInfo {
  const indexPath = path.join(contextDir, "index.toon");
  if (!fs.existsSync(indexPath)) return { stale: false };

  const indexMtime = fs.statSync(indexPath).mtimeMs;

  const newerToon = findNewerSiblingToon(contextDir, indexMtime);
  if (newerToon) {
    return {
      stale: true,
      reason: `${newerToon} was edited after index.toon (${newerToon} was likely hand-enriched). Run Update Context to sync it.`,
    };
  }

  const newerSource = findNewerSourceFile(rootDir, scanDirectories, indexMtime);
  if (newerSource) {
    return {
      stale: true,
      reason: `${newerSource} changed after the last scan. Context may be missing recent code changes.`,
    };
  }

  return { stale: false };
}

function findNewerSiblingToon(
  contextDir: string,
  indexMtime: number,
): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(contextDir, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (
      !entry.isFile() ||
      entry.name === "index.toon" ||
      !entry.name.endsWith(".toon")
    ) {
      continue;
    }
    const fullPath = path.join(contextDir, entry.name);
    try {
      if (fs.statSync(fullPath).mtimeMs > indexMtime) return entry.name;
    } catch {
      /* skip unreadable file */
    }
  }

  return null;
}

function findNewerSourceFile(
  rootDir: string,
  scanDirectories: string[],
  indexMtime: number,
): string | null {
  const resolvedDirs = resolveProjectSourceDirectories(rootDir, scanDirectories);

  for (const dir of resolvedDirs) {
    const found = walkForNewerFile(
      path.resolve(rootDir, dir),
      rootDir,
      indexMtime,
    );
    if (found) return found;
  }

  return null;
}

// Stops at the first newer file found — sufficient to flag staleness and
// name an example without paying the cost of a full-tree scan every time.
function walkForNewerFile(
  dir: string,
  rootDir: string,
  indexMtime: number,
): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      const nested = walkForNewerFile(fullPath, rootDir, indexMtime);
      if (nested) return nested;
      continue;
    }

    if (!SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) continue;

    try {
      if (fs.statSync(fullPath).mtimeMs > indexMtime) {
        return path.relative(rootDir, fullPath).replace(/\\/g, "/");
      }
    } catch {
      /* skip unreadable file */
    }
  }

  return null;
}
