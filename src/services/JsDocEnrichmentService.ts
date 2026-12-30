import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../core/TableStructure";
import { logicalFacetName } from "../core/ContextManifest";

const FACETS = new Set(["react_components", "react_hooks"]);
const MAX = 500;
const ENRICHED_COLUMNS = [
  "Description",
  "Params",
  "Returns",
  "DomainConcept",
  "BusinessRule",
  "Provenance",
];

export interface EnrichmentResult {
  tables: TableStructure[];
  warnings: string[];
  changed: number;
}

type Docs = { description?: string; params?: string; returns?: string };
type ExpertReview = { domainConcept: string; businessRule: string };

/** Enriches existing React rows without creating entities or changing Purpose. */
export async function enrichReactTables(
  rootDir: string,
  tables: TableStructure[],
  tablePrefix = "",
): Promise<EnrichmentResult> {
  const warnings: string[] = [];
  const warned = new Set<string>();
  let changed = 0;
  const reviewed = readReview(
    path.join(rootDir, "fluyo/context/domain-review.md"),
  );
  const documentCache = new Map<string, vscode.TextDocument>();
  const symbolCache = new Map<string, vscode.DocumentSymbol[] | undefined>();

  const output: TableStructure[] = [];
  for (const table of tables) {
    if (!FACETS.has(logicalFacetName(table.name, tablePrefix))) {
      output.push(table);
      continue;
    }

    const columns = [...table.columns];
    for (const column of ENRICHED_COLUMNS) {
      if (!columns.includes(column)) columns.push(column);
    }

    const rows: string[][] = [];
    for (const row of table.rows) {
      const values = [...row];
      while (values.length < columns.length) values.push("-");
      const file = get(values, columns, "File");
      const name = get(values, columns, "Name");
      const docs = await readDocs(
        rootDir,
        file,
        name,
        warnings,
        warned,
        documentCache,
        symbolCache,
      );
      set(values, columns, "Description", docs.description ?? "-");
      set(values, columns, "Params", docs.params ?? "-");
      // Scanner-specific return information has precedence over an empty JSDoc return.
      const scannerReturns = get(values, columns, "Returns");
      const returnsValue =
        scannerReturns !== "-" ? scannerReturns : (docs.returns ?? "-");
      set(values, columns, "Returns", returnsValue);

      const identity = `${logicalFacetName(table.name, tablePrefix)}|${name}|${file}`;
      const expert = reviewed.get(identity);
      if (expert) {
        set(values, columns, "DomainConcept", expert.domainConcept);
        set(values, columns, "BusinessRule", expert.businessRule);
      } else {
        // A revoked pending review must not leave stale ontology in the row.
        set(values, columns, "DomainConcept", "-");
        set(values, columns, "BusinessRule", "-");
      }

      const provenance = [
        source("Description", docs.description ? "jsdoc" : "-"),
        source("Params", docs.params ? "jsdoc" : "-"),
        source(
          "Returns",
          returnsValue !== "-"
            ? scannerReturns !== "-"
              ? "scanner"
              : "jsdoc"
            : "-",
        ),
        source("DomainConcept", expert ? "expert" : "-"),
        source("BusinessRule", expert ? "expert" : "-"),
      ]
        .filter(Boolean)
        .join(";");
      set(values, columns, "Provenance", provenance || "-");
      changed++;
      rows.push(values);
    }
    output.push(new TableStructure(table.name, columns, rows));
  }

  return { tables: output, warnings, changed };
}

function get(row: string[], columns: string[], field: string): string {
  const index = columns.indexOf(field);
  return index >= 0 ? (row[index] ?? "-") : "-";
}

function source(field: string, value: string): string {
  return value === "-" ? "" : `${field}=${value}`;
}

function set(
  row: string[],
  columns: string[],
  field: string,
  value: string,
): void {
  row[columns.indexOf(field)] = value || "-";
}

async function readDocs(
  rootDir: string,
  file: string,
  name: string,
  warnings: string[],
  warned: Set<string>,
  documentCache: Map<string, vscode.TextDocument>,
  symbolCache: Map<string, vscode.DocumentSymbol[] | undefined>,
): Promise<Docs> {
  if (!file || file === "-" || !name || name === "-") return {};
  const absolute = path.resolve(rootDir, file);
  try {
    let document = documentCache.get(absolute);
    if (!document) {
      document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(absolute),
      );
      documentCache.set(absolute, document);
    }

    let symbols = symbolCache.get(absolute);
    if (!symbolCache.has(absolute)) {
      symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
        "vscode.executeDocumentSymbolProvider",
        document.uri,
      );
      symbolCache.set(absolute, symbols);
      if (!symbols && !warned.has(`provider:${file}`)) {
        warnings.push(
          `JSDoc symbol provider unavailable for ${file}; using source fallback`,
        );
        warned.add(`provider:${file}`);
      }
    }

    const matches = flattenSymbols(symbols).filter(
      (symbol) => symbol.name === name,
    );
    if (matches.length > 1) {
      warnings.push(`JSDoc association ambiguous for ${file}:${name}`);
      return {};
    }
    if (matches.length === 1) {
      const block = precedingComment(
        document.getText(),
        document.offsetAt(matches[0].range.start),
      );
      return block
        ? parseDocs(block)
        : missingWarning(file, name, warnings, warned);
    }

    return parseRegexFallback(document.getText(), name, file, warnings, warned);
  } catch (error) {
    if (!warned.has(`read:${file}`)) {
      warnings.push(`JSDoc skipped for ${file}: ${(error as Error).message}`);
      warned.add(`read:${file}`);
    }
    return {};
  }
}

function flattenSymbols(
  symbols: vscode.DocumentSymbol[] | undefined,
): vscode.DocumentSymbol[] {
  return (symbols ?? []).flatMap((symbol) => [
    symbol,
    ...flattenSymbols(symbol.children),
  ]);
}

function precedingComment(content: string, offset: number): string | undefined {
  const before = content.slice(0, offset);
  const match = /\/\*\*[\s\S]*?\*\/\s*$/.exec(before);
  return match?.[0];
}

function parseRegexFallback(
  content: string,
  name: string,
  file: string,
  warnings: string[],
  warned: Set<string>,
): Docs {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    `\\/\\*\\*[\\s\\S]*?\\*\\/\\s*(?:export\\s+)?(?:default\\s+)?(?:function|const)\\s+${escaped}\\b`,
  ).exec(content);
  if (!match) return missingWarning(file, name, warnings, warned);
  const block = match[0].slice(0, match[0].lastIndexOf("*/") + 2);
  return parseDocs(block);
}

function parseDocs(block: string): Docs {
  const lines = block
    .replace(/^\s*\/\*\*?|\*\/\s*$/g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*?\s?/, "").trim());
  const description = clean(
    lines.filter((line) => line && !line.startsWith("@")).join(" "),
  );
  const params = parseParamTags(lines);
  const returns = compactTags(lines, /^@returns?\s+(?:\{([^}]+)\}\s+)?(.+)$/);
  return { description, params, returns };
}

function parseParamTags(lines: string[]): string | undefined {
  const values = lines.flatMap((line) => {
    const match =
      /^@param\s+(?:\{([^}]+)\}\s+)?(\[?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\]?)(?:\s+(.+))?$/.exec(
        line,
      );
    if (!match) return [];
    return [match[1] ? `${match[2]}: ${match[1]}` : match[2]];
  });
  return values.length ? clean(values.join("; ")) : undefined;
}

function compactTags(lines: string[], pattern: RegExp): string | undefined {
  const values = lines.flatMap((line) => {
    const match = pattern.exec(line);
    return match ? [match[1] ? `${match[2]}: ${match[1]}` : match[2]] : [];
  });
  return values.length ? clean(values.join("; ")) : undefined;
}

function clean(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const result = value
    .replace(/[|\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX);
  return result || undefined;
}

function missingWarning(
  file: string,
  name: string,
  warnings: string[],
  warned: Set<string>,
): Docs {
  const key = `missing:${file}:${name}`;
  if (!warned.has(key)) {
    warnings.push(`No usable JSDoc found for ${file}:${name}`);
    warned.add(key);
  }
  return {};
}

function readReview(file: string): Map<string, ExpertReview> {
  const result = new Map<string, ExpertReview>();
  if (!fs.existsSync(file)) return result;
  try {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const cells = line.split("|").map((cell) => cell.trim());
      if (
        cells.length >= 7 &&
        cells[2] &&
        cells[2] !== "Identity" &&
        cells[6] === "expert"
      ) {
        const identity = cells[2].replace(/::/g, "|");
        if (cells[4] !== "-" || cells[5] !== "-") {
          result.set(identity, {
            domainConcept: cells[4] || "-",
            businessRule: cells[5] || "-",
          });
        }
      }
    }
  } catch {
    // A review file is optional and must not block Generate.
  }
  return result;
}
