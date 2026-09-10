import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";

// Detects exported React components (function and arrow function forms)
const FUNC_EXPORT = /export\s+(?:default\s+)?function\s+([A-Z]\w*)\s*\(/g;
const ARROW_EXPORT =
  /export\s+const\s+([A-Z]\w*)\s*(?::[^=]+)?\s*=\s*(?:\([^)]*\)|[^=])*=>/g;
const IMPORT_FROM = /from\s+['"]([^'"]+)['"]/g;
const HOOK_IMPORT = /import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g;
const PROPS_DESTRUCTURE = /\(\s*\{([^}]{0,120})\}/;

export class ReactComponentScanner implements Scanner {
  readonly facetName = "react_components";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const rows: string[][] = [];

    for (const dir of scanDirectories) {
      const absDir = path.resolve(rootDir, dir);
      const files = collectFiles(absDir, [".tsx", ".jsx"], errors);

      for (const filePath of files) {
        try {
          const content = fs.readFileSync(filePath, "utf-8");
          const rel = path.relative(rootDir, filePath).replace(/\\/g, "/");

          const names = extractExportedComponents(content);
          if (names.length === 0) continue;

          const props = extractProps(content);
          const consumes = extractHookImports(content);

          for (const name of names) {
            rows.push([name, rel, "-", props, consumes]);
          }
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    return {
      table: new TableStructure(
        "react_components",
        ["Name", "File", "Purpose", "Props", "Consumes"],
        rows,
      ),
      errors,
    };
  }
}

function extractExportedComponents(content: string): string[] {
  const names = new Set<string>();
  let m: RegExpExecArray | null;

  FUNC_EXPORT.lastIndex = 0;
  while ((m = FUNC_EXPORT.exec(content))) names.add(m[1]);

  ARROW_EXPORT.lastIndex = 0;
  while ((m = ARROW_EXPORT.exec(content))) names.add(m[1]);

  return [...names];
}

function extractProps(content: string): string {
  const m = PROPS_DESTRUCTURE.exec(content);
  if (!m) return "-";
  const props = m[1]
    .split(",")
    .map((p) => p.trim().split(/[?:]/)[0].trim())
    .filter((p) => p && !p.includes("{") && !p.includes("}") && p !== "...")
    .slice(0, 5);
  return props.length ? props.join(",") : "-";
}

function extractHookImports(content: string): string {
  const hooks = new Set<string>();
  HOOK_IMPORT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HOOK_IMPORT.exec(content))) {
    const symbols = m[1].split(",").map((s) =>
      s
        .trim()
        .split(/\s+as\s+/)[0]
        .trim(),
    );
    for (const s of symbols) {
      if (s.startsWith("use")) hooks.add(s);
    }
  }
  return hooks.size ? [...hooks].join(",") : "-";
}

export function collectFiles(
  dir: string,
  extensions: string[],
  errors: string[],
): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && e.name !== "node_modules" && e.name !== "dist") {
        results.push(...collectFiles(full, extensions, errors));
      } else if (e.isFile() && extensions.some((ext) => e.name.endsWith(ext))) {
        results.push(full);
      }
    }
  } catch (err) {
    errors.push(`Cannot read ${dir}: ${(err as Error).message}`);
  }

  return results;
}
