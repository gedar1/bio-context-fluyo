import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "../react/ReactComponentScanner";

interface CellDefinition {
  type?: unknown;
  parent?: unknown;
  description?: unknown;
  tools?: unknown;
}

export class BioCoreRegistryScanner implements Scanner {
  readonly facetName = "biocore_cells";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const rows: string[][] = [];

    for (const directory of scanDirectories) {
      const files = collectFiles(
        path.resolve(rootDir, directory),
        [".json"],
        errors,
      ).filter((file) => path.basename(file).toLowerCase() === "registry.json");

      for (const filePath of files) {
        try {
          const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf-8"));
          if (!isCellRegistry(parsed)) continue;

          const file = path.relative(rootDir, filePath).replace(/\\/g, "/");
          for (const cell of parsed.cells) {
            const type = asText(cell.type);
            if (!type) continue;

            rows.push([
              type,
              asText(cell.parent),
              asText(cell.description),
              asList(cell.tools),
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
        ["Name", "Parent", "Description", "Tools", "File"],
        deduplicateRows(rows),
      ),
      errors,
    };
  }
}

function isCellRegistry(value: unknown): value is { cells: CellDefinition[] } {
  if (!value || typeof value !== "object") return false;
  const cells = (value as { cells?: unknown }).cells;
  return Array.isArray(cells);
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

function deduplicateRows(rows: string[][]): string[][] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = row.join("\u0000");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
