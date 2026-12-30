import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../core/TableStructure";

const FACETS = new Set(["react_components", "react_hooks"]);
const MAX = 500;

export interface EnrichmentResult {
  tables: TableStructure[];
  warnings: string[];
  changed: number;
}

type Docs = { description?: string; params?: string; returns?: string };

export function enrichReactTables(rootDir: string, tables: TableStructure[]): EnrichmentResult {
  const warnings: string[] = [];
  let changed = 0;
  const reviewed = readReview(path.join(rootDir, "fluyo/context/domain-review.md"));
  const output = tables.map((table) => {
    if (!FACETS.has(table.name)) return table;
    const columns = [...table.columns];
    for (const col of ["Description", "Params", "Returns", "DomainConcept", "BusinessRule", "Provenance"]) {
      if (!columns.includes(col)) columns.push(col);
    }
    const rows = table.rows.map((row) => {
      const values = [...row];
      while (values.length < columns.length) values.push("-");
      const file = values[columns.indexOf("File")] ?? "-";
      const name = values[columns.indexOf("Name")] ?? "-";
      const docs = readDocs(rootDir, file, name, warnings);
      set(values, columns, "Description", docs.description ?? "-");
      set(values, columns, "Params", docs.params ?? "-");
      if ((values[columns.indexOf("Returns")] ?? "-") === "-") set(values, columns, "Returns", docs.returns ?? "-");
      const identity = `${table.name}|${name}|${file}`;
      const expert = reviewed.get(identity);
      if (expert) {
        set(values, columns, "DomainConcept", expert.domainConcept);
        set(values, columns, "BusinessRule", expert.businessRule);
      }
      const provenance = [
        source("Description", docs.description ? "jsdoc" : "-"),
        source("Params", docs.params ? "jsdoc" : "-"),
        source("Returns", docs.returns ? "jsdoc" : (values[columns.indexOf("Returns")] !== "-" ? "scanner" : "-")),
        source("DomainConcept", expert ? "expert" : "-"),
        source("BusinessRule", expert ? "expert" : "-"),
      ].filter(Boolean).join(";");
      set(values, columns, "Provenance", provenance || "-");
      changed++;
      return values;
    });
    return new TableStructure(table.name, columns, rows);
  });
  return { tables: output, warnings, changed };
}

function source(field: string, value: string): string { return value === "-" ? "" : `${field}=${value}`; }
function set(row: string[], columns: string[], field: string, value: string): void { row[columns.indexOf(field)] = value || "-"; }

function readDocs(rootDir: string, file: string, name: string, warnings: string[]): Docs {
  if (!file || file === "-") return {};
  try {
    const content = fs.readFileSync(path.join(rootDir, file), "utf8");
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`/\\*\\*[\\s\\S]*?\\*/\\s*(?:export\\s+)?(?:default\\s+)?(?:function|const)\\s+${escaped}\\b`).exec(content);
    if (!match) return {};
    const block = match[0].slice(0, match[0].lastIndexOf("*/") + 2);
    const lines = block.replace(/^\s*\/\*\*?|\*\/\s*$/g, "").split(/\r?\n/).map((line) => line.replace(/^\s*\*?\s?/, "").trim());
    const description = clean(lines.filter((line) => line && !line.startsWith("@")).join(" "));
    const params = compactTags(lines, /^@param\s+(?:\{([^}]+)\}\s+)?(\[?[^ ]+\]?)(?:\s+(.+))?$/);
    const returns = compactTags(lines, /^@returns?\s+(?:\{([^}]+)\}\s+)?(.+)$/);
    return { description, params, returns };
  } catch (error) { warnings.push(`JSDoc skipped for ${file}: ${(error as Error).message}`); return {}; }
}
function compactTags(lines: string[], pattern: RegExp): string | undefined {
  const values = lines.flatMap((line) => { const m = pattern.exec(line); return m ? [m[1] ? `${m[2]}: ${m[1]}` : m[2]] : []; });
  return values.length ? clean(values.join("; ")) : undefined;
}
function clean(value: string | undefined): string | undefined { if (!value) return undefined; const result = value.replace(/[|\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX); return result || undefined; }

function readReview(file: string): Map<string, { domainConcept: string; businessRule: string }> {
  const result = new Map<string, { domainConcept: string; businessRule: string }>();
  if (!fs.existsSync(file)) return result;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length >= 6 && cells[1] && cells[1] !== "Identity" && cells[5] === "expert") result.set(cells[1].replace(/::/g, "|"), { domainConcept: cells[3] || "-", businessRule: cells[4] || "-" });
  }
  return result;
}
