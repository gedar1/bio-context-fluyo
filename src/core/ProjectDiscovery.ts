import * as fs from "node:fs";
import * as path from "node:path";

const SKIPPED_DIRECTORIES = new Set([
  ".git",
  ".next",
  ".nuxt",
  ".turbo",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
  "vendor",
]);

/**
 * Finds every package manifest below a workspace root without depending on
 * conventions such as `frontend`, `apps`, or `packages`.
 */
export function discoverPackageJsonPaths(rootDir: string): string[] {
  const manifests: string[] = [];
  walkDirectories(rootDir, manifests);
  return manifests;
}

/**
 * Resolves configured source directories for the workspace root and for every
 * nested JavaScript/TypeScript project found through its package.json.
 */
export function resolveProjectSourceDirectories(
  rootDir: string,
  sourceDirectories: string[],
): string[] {
  const projectRoots = [
    rootDir,
    ...discoverPackageJsonPaths(rootDir).map((manifest) =>
      path.dirname(manifest),
    ),
  ];
  const resolved = new Set<string>();

  for (const projectRoot of projectRoots) {
    for (const sourceDirectory of sourceDirectories) {
      const sourcePath = path.resolve(projectRoot, sourceDirectory);
      if (
        !isWithinDirectory(projectRoot, sourcePath) ||
        !isDirectory(sourcePath)
      ) {
        continue;
      }

      resolved.add(path.relative(rootDir, sourcePath).replace(/\\/g, "/"));
    }
  }

  return [...resolved];
}

function walkDirectories(directory: string, manifests: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isFile() && entry.name === "package.json") {
      manifests.push(fullPath);
      continue;
    }

    if (entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name)) {
      walkDirectories(fullPath, manifests);
    }
  }
}

function isDirectory(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

function isWithinDirectory(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}
