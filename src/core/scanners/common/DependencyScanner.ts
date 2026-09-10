import * as fs from "node:fs";
import { TableStructure } from "../../TableStructure";
import { discoverPackageJsonPaths } from "../../ProjectDiscovery";
import { Scanner, ScanResult } from "../Scanner";

// Skip dev packages that add noise without value for AI context
const SKIP_DEV_PREFIXES = [
  "@types/",
  "eslint",
  "prettier",
  "jest",
  "vitest",
  "husky",
  "lint-staged",
  "commitlint",
];

type PkgJson = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

export class DependencyScanner implements Scanner {
  readonly facetName = "dependencies";

  async scan(rootDir: string, _scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const seen = new Set<string>();
    const rows: string[][] = [];

    // Include every package in the workspace, regardless of its directory name.
    const pkgPaths = discoverPackageJsonPaths(rootDir);

    for (const pkgPath of pkgPaths) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as PkgJson;

        for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
          if (!seen.has(name)) {
            seen.add(name);
            rows.push([name, truncateVersion(version), "prod"]);
          }
        }

        for (const [name, version] of Object.entries(
          pkg.devDependencies ?? {},
        )) {
          if (
            !seen.has(name) &&
            !SKIP_DEV_PREFIXES.some((p) => name.startsWith(p))
          ) {
            seen.add(name);
            rows.push([name, truncateVersion(version), "dev"]);
          }
        }
      } catch (err) {
        errors.push(`Failed to parse ${pkgPath}: ${(err as Error).message}`);
      }
    }

    if (rows.length === 0 && pkgPaths.length === 0) {
      errors.push(`package.json not found under ${rootDir}`);
    }

    return {
      table: new TableStructure(
        "dependencies",
        ["Name", "Version", "Type"],
        rows,
      ),
      errors,
    };
  }
}

// Extracts semver from URLs (e.g. vtex typings) and truncates long strings
function truncateVersion(version: string): string {
  if (version.startsWith("http")) {
    const semver = /@([\d]+\.[\d]+\.[\d]+)/.exec(version);
    return semver ? semver[1] : version.slice(0, 20) + "…";
  }
  return version.length > 30 ? version.slice(0, 28) + "…" : version;
}
