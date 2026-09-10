import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "../react/ReactComponentScanner";

interface TenantProfile {
  description?: unknown;
  allowedCells?: unknown;
  agentFile?: unknown;
}

export class BioCoreProfileScanner implements Scanner {
  readonly facetName = "biocore_profiles";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const rows: string[][] = [];

    for (const directory of scanDirectories) {
      const files = collectFiles(
        path.resolve(rootDir, directory),
        [".json"],
        errors,
      ).filter(
        (file) => path.basename(file).toLowerCase() === "tenant-profiles.json",
      );

      for (const filePath of files) {
        try {
          const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf-8"));
          if (!isProfileRegistry(parsed)) continue;

          const file = path.relative(rootDir, filePath).replace(/\\/g, "/");
          for (const [name, profile] of Object.entries(parsed.profiles)) {
            rows.push([
              sanitize(name),
              asList(profile.allowedCells),
              asText(profile.agentFile),
              asText(profile.description),
              file,
            ]);
          }
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    return {
      table: new TableStructure(
        this.facetName,
        ["Name", "AllowedCells", "AgentFile", "Description", "File"],
        rows,
      ),
      errors,
    };
  }
}

function isProfileRegistry(
  value: unknown,
): value is { profiles: Record<string, TenantProfile> } {
  if (!value || typeof value !== "object") return false;
  const profiles = (value as { profiles?: unknown }).profiles;
  return Boolean(profiles && typeof profiles === "object" && !Array.isArray(profiles));
}

function asText(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") return "-";
  return sanitize(value);
}

function asList(value: unknown): string {
  if (!Array.isArray(value)) return "-";
  const values = value.filter((item): item is string => typeof item === "string");
  return values.length ? sanitize(values.join(",")) : "-";
}

function sanitize(value: string): string {
  return value.replace(/[|\r\n]+/g, " ").trim() || "-";
}
