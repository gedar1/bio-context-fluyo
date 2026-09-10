import * as fs from "node:fs";
import * as path from "node:path";

export const COMPACT_CONTEXT_FORMAT = "fluyo-context/compact-v1";

export interface ToonTable {
  name: string;
  columns: string[];
  rows: string[][];
}

export interface FacetStat {
  facet: string;
  file: string;
  kind: string;
  rows: number;
  columns: string;
}

export interface ContextFacet {
  logicalName: string;
  physicalName: string;
  file: string;
  kind: string;
  table: ToonTable;
}

export interface ContextIndex {
  compact: boolean;
  meta: Map<string, string>;
  tables: ToonTable[];
  facets: FacetStat[];
  tablePrefix: string;
}

export interface CompactIndexOptions {
  rootDir: string;
  tables: ToonTable[];
  frameworks: string;
  architecture: string;
  architectureConfidence?: number;
  architectureEvidence?: string[];
  errors?: string[];
  tablePrefix?: string;
  source?: string;
  lastChange?: string;
  newEntities?: string[];
}

export function parseToon(content: string): ToonTable[] {
  const tables: ToonTable[] = [];
  let current: ToonTable | null = null;

  for (const raw of content.split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;

    if (line.startsWith("--- ")) {
      current = { name: line.slice(4).trim(), columns: [], rows: [] };
      tables.push(current);
    } else if (current && current.columns.length === 0) {
      current.columns = line.split(" | ").map((cell) => cell.trim());
    } else if (current) {
      current.rows.push(line.split(" | ").map((cell) => cell.trim()));
    }
  }

  return tables;
}

export function formatToon(table: ToonTable): string {
  const header = `--- ${table.name}`;
  const columns = table.columns.join(" | ");
  const rows = table.rows.map((row) => row.join(" | ")).join("\n");
  return `${header}\n${columns}${rows ? `\n${rows}` : ""}`;
}

export function logicalFacetName(
  physicalName: string,
  tablePrefix = "",
): string {
  return tablePrefix && physicalName.startsWith(tablePrefix)
    ? physicalName.slice(tablePrefix.length)
    : physicalName;
}

export function readContextIndex(contextDir: string): ContextIndex {
  const indexPath = path.join(contextDir, "index.toon");
  if (!fs.existsSync(indexPath)) {
    return {
      compact: false,
      meta: new Map(),
      tables: [],
      facets: [],
      tablePrefix: "",
    };
  }

  const tables = parseToon(fs.readFileSync(indexPath, "utf-8"));
  const meta = tableToMap(tables.find((table) => table.name === "meta"));
  const tablePrefix = meta.get("table_prefix") ?? "";
  const statsTable = tables.find((table) => table.name === "facet_stats");
  const compact =
    meta.get("format") === COMPACT_CONTEXT_FORMAT &&
    Boolean(statsTable) &&
    tables.some((table) => table.name === "architecture_summary");

  const facets = compact
    ? parseFacetStats(statsTable)
    : tables
        .filter((table) => table.name !== "meta")
        .map((table) => ({
          facet: logicalFacetName(table.name, tablePrefix),
          file: `${table.name}.toon`,
          kind: inferFacetKind(
            logicalFacetName(table.name, tablePrefix),
            table,
          ),
          rows: table.rows.length,
          columns: table.columns.join(","),
        }));

  return { compact, meta, tables, facets, tablePrefix };
}

export function readContextFacets(
  contextDir: string,
  index: ContextIndex,
  allowedFacets?: Set<string>,
): ContextFacet[] {
  if (!index.compact) {
    return index.tables
      .filter((table) => table.name !== "meta")
      .map((table) => {
        const logicalName = logicalFacetName(table.name, index.tablePrefix);
        return {
          logicalName,
          physicalName: table.name,
          file: `${table.name}.toon`,
          kind: inferFacetKind(logicalName, table),
          table: { ...table, name: logicalName },
        };
      })
      .filter(
        (facet) => !allowedFacets || allowedFacets.has(facet.logicalName),
      );
  }

  return index.facets
    .filter((stat) => !allowedFacets || allowedFacets.has(stat.facet))
    .flatMap((stat) => {
      const file = path.basename(stat.file);
      const filePath = path.join(contextDir, file);
      if (!fs.existsSync(filePath)) return [];

      try {
        const parsed = parseToon(fs.readFileSync(filePath, "utf-8"));
        const table = parsed.find((candidate) => candidate.name !== "meta");
        if (!table) return [];
        return [
          {
            logicalName: stat.facet,
            physicalName: table.name,
            file,
            kind: stat.kind,
            table: { ...table, name: stat.facet },
          },
        ];
      } catch {
        return [];
      }
    });
}

export function writeFacetFile(
  contextDir: string,
  facet: ContextFacet,
  table?: ToonTable,
): void {
  const physicalTable = {
    ...(table ?? facet.table),
    name: facet.physicalName,
  };
  fs.writeFileSync(
    path.join(contextDir, path.basename(facet.file)),
    `${formatToon(physicalTable)}\n`,
    "utf-8",
  );
}

export function writeCompactIndex(
  outputDir: string,
  options: CompactIndexOptions,
): void {
  const tablePrefix = options.tablePrefix ?? "";
  const tables = options.tables.filter((table) => table.name !== "meta");
  const stats = tables.map((table) => {
    const facet = logicalFacetName(table.name, tablePrefix);
    return {
      facet,
      file: `${table.name}.toon`,
      kind: inferFacetKind(facet, table),
      rows: table.rows.length,
      columns: table.columns.join(","),
    } satisfies FacetStat;
  });

  const totalRows = tables.reduce((sum, table) => sum + table.rows.length, 0);
  const metaRows: string[][] = [
    ["format", COMPACT_CONTEXT_FORMAT],
    ["project", path.basename(options.rootDir)],
    ["generated", new Date().toISOString().split("T")[0]],
    ["frameworks", options.frameworks || "unknown"],
    ["architecture", options.architecture || "generic"],
    [
      "architecture_confidence",
      options.architectureConfidence === undefined
        ? "-"
        : options.architectureConfidence.toFixed(2),
    ],
    [
      "architecture_evidence",
      (options.architectureEvidence ?? []).join(",") || "-",
    ],
    ["table_prefix", tablePrefix || "-"],
    ["facet_count", String(stats.length)],
    ["total_rows", String(totalRows)],
    ["files", stats.map((stat) => stat.file).join(",") || "-"],
    ["source", options.source ?? "regex"],
    ["last_change", options.lastChange ?? "-"],
    [
      "new_entities",
      options.newEntities && options.newEntities.length > 0
        ? options.newEntities.join(",")
        : "-",
    ],
  ];
  if (options.errors && options.errors.length > 0) {
    metaRows.push(["errors", String(options.errors.length)]);
  }

  const statsRows = stats.map((stat) => [
    stat.facet,
    stat.file,
    stat.kind,
    String(stat.rows),
    stat.columns,
  ]);

  const summaryRows = buildArchitectureSummary(
    tables,
    options.architecture || "generic",
    tablePrefix,
  );

  const sections = [
    formatToon({ name: "meta", columns: ["Key", "Value"], rows: metaRows }),
    formatToon({
      name: "facet_stats",
      columns: ["Facet", "File", "Kind", "Rows", "Columns"],
      rows: statsRows,
    }),
    formatToon({
      name: "architecture_summary",
      columns: ["Profile", "Layer", "Count", "Facets", "Examples"],
      rows: summaryRows,
    }),
  ];

  fs.writeFileSync(
    path.join(outputDir, "index.toon"),
    sections.join("\n\n") + "\n",
    "utf-8",
  );
}

function parseFacetStats(table: ToonTable | undefined): FacetStat[] {
  if (!table) return [];
  const index = new Map(
    table.columns.map((column, i) => [column.toLowerCase(), i]),
  );
  const get = (row: string[], column: string): string =>
    row[index.get(column.toLowerCase()) ?? -1] ?? "";

  return table.rows
    .map((row) => ({
      facet: get(row, "facet"),
      file: get(row, "file"),
      kind: get(row, "kind") || "support",
      rows: Number(get(row, "rows")) || 0,
      columns: get(row, "columns"),
    }))
    .filter((stat) => stat.facet && stat.file);
}

function tableToMap(table: ToonTable | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!table) return map;
  for (const row of table.rows) {
    if (row[0]) map.set(row[0], row[1] ?? "");
  }
  return map;
}

function inferFacetKind(facet: string, table: ToonTable): string {
  if (facet === "relationships") return "graph";
  if (facet === "dependencies") return "support";
  if (
    facet.startsWith("biocore_") ||
    facet === "node_mounts" ||
    table.columns.includes("Layer")
  ) {
    return "architecture";
  }
  if (table.columns.includes("Purpose")) return "entity";
  return "support";
}

function buildArchitectureSummary(
  tables: ToonTable[],
  profile: string,
  tablePrefix: string,
): string[][] {
  const grouped = new Map<
    string,
    { count: number; facets: Set<string>; examples: string[] }
  >();

  for (const table of tables) {
    const facet = logicalFacetName(table.name, tablePrefix);
    const layerIndex = table.columns.indexOf("Layer");
    if (layerIndex < 0) {
      if (table.rows.length === 0) continue;
      grouped.set(`${profile}|${facet}`, {
        count: table.rows.length,
        facets: new Set([facet]),
        examples: table.rows.slice(0, 3).map((row) => row[0] ?? "-"),
      });
      continue;
    }

    const nameIndex = Math.max(table.columns.indexOf("Name"), 0);
    for (const row of table.rows) {
      const layer = row[layerIndex] || "Unclassified";
      const key = `${profile}|${layer}`;
      const current = grouped.get(key) ?? {
        count: 0,
        facets: new Set<string>(),
        examples: [],
      };
      current.count += 1;
      current.facets.add(facet);
      if (current.examples.length < 3 && row[nameIndex]) {
        current.examples.push(row[nameIndex]);
      }
      grouped.set(key, current);
    }
  }

  return [...grouped.entries()].map(([key, value]) => {
    const [keyProfile, layer] = key.includes("|")
      ? key.split("|")
      : [profile, key];
    return [
      cleanCell(keyProfile || profile),
      cleanCell(layer),
      String(value.count),
      cleanCell([...value.facets].join(",")),
      cleanCell(value.examples.join(",") || "-"),
    ];
  });
}

function cleanCell(value: string): string {
  return value.replace(/[|\r\n]/g, ",").trim() || "-";
}
