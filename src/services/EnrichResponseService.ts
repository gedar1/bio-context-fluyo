import * as fs from "node:fs";
import * as path from "node:path";
import {
  ContextFacet,
  ContextIndex,
  ToonTable,
  formatToon,
  logicalFacetName,
  parseToon,
  readContextFacets,
  readContextIndex,
  writeCompactIndex,
  writeFacetFile,
} from "../core/ContextManifest";

export interface EnrichApplySummary {
  tables: number;
  rows: number;
  changed: number;
}

export class EnrichResponseError extends Error {}

export function applyEnrichResponse(
  contextDir: string,
  rootDir: string,
  responseContent: string,
): EnrichApplySummary {
  const index = readContextIndex(contextDir);
  const facets = readContextFacets(contextDir, index);
  const responseTables = parseStrictToon(responseContent);
  const byName = new Map<string, ContextFacet>();
  for (const facet of facets) byName.set(facet.logicalName, facet);

  const updates: Array<{
    facet: ContextFacet;
    table: ToonTable;
    changed: number;
  }> = [];
  const seen = new Set<string>();
  for (const response of responseTables) {
    const logicalName = logicalFacetName(response.name, index.tablePrefix);
    const facet = byName.get(logicalName);
    if (!facet || seen.has(logicalName)) {
      throw new EnrichResponseError(
        `Faceta desconocida o duplicada: ${response.name}`,
      );
    }
    seen.add(logicalName);
    const original = facet.table;
    if (
      response.columns.length !== original.columns.length ||
      response.columns.some((column, i) => column !== original.columns[i])
    ) {
      throw new EnrichResponseError(
        `Las columnas de ${logicalName} deben conservarse exactamente.`,
      );
    }
    if (response.rows.length !== original.rows.length) {
      throw new EnrichResponseError(
        `Las filas de ${logicalName} deben conservarse exactamente.`,
      );
    }
    const purposeIndex = original.columns.indexOf("Purpose");
    if (purposeIndex < 0) {
      if (
        response.rows.some(
          (row, i) =>
            row.join("\u0000") !== (original.rows[i] ?? []).join("\u0000"),
        )
      ) {
        throw new EnrichResponseError(
          `La faceta ${logicalName} no permite cambios.`,
        );
      }
      updates.push({ facet, table: original, changed: 0 });
      continue;
    }
    const originalById = new Map<string, string[]>();
    for (const row of original.rows) {
      const id = rowIdentity(original.columns, row);
      if (originalById.has(id))
        throw new EnrichResponseError(
          `Identidad duplicada en ${logicalName}: ${id}`,
        );
      originalById.set(id, row);
    }
    const responseIds = new Set<string>();
    let changed = 0;
    for (const row of response.rows) {
      const id = rowIdentity(response.columns, row);
      if (responseIds.has(id) || !originalById.has(id)) {
        throw new EnrichResponseError(
          `Identidad nueva, duplicada o modificada en ${logicalName}: ${id}`,
        );
      }
      responseIds.add(id);
      const originalRow = originalById.get(id)!;
      for (let i = 0; i < row.length; i++) {
        if (i !== purposeIndex && row[i] !== originalRow[i]) {
          throw new EnrichResponseError(
            `Solo Purpose puede cambiar en ${logicalName} (${id}).`,
          );
        }
      }
      if (row[purposeIndex] !== originalRow[purposeIndex]) changed++;
    }
    const responseById = new Map(
      response.rows.map((row) => [rowIdentity(response.columns, row), row]),
    );
    const rows = original.rows.map((originalRow) => {
      const responseRow = responseById.get(
        rowIdentity(original.columns, originalRow),
      )!;
      const updated = [...originalRow];
      updated[purposeIndex] = responseRow[purposeIndex];
      return updated;
    });
    if (responseIds.size !== originalById.size) {
      throw new EnrichResponseError(`Faltan filas en ${logicalName}.`);
    }
    updates.push({ facet, table: { ...original, rows }, changed });
  }

  if (responseTables.length === 0)
    throw new EnrichResponseError("La respuesta no contiene facetas.");
  for (const update of updates) {
    if (update.changed > 0)
      writeFacetFile(contextDir, update.facet, update.table);
  }
  rebuildIndex(contextDir, rootDir, index, updates);
  return {
    tables: responseTables.length,
    rows: responseTables.reduce((sum, table) => sum + table.rows.length, 0),
    changed: updates.reduce((sum, update) => sum + update.changed, 0),
  };
}

function parseStrictToon(content: string): ToonTable[] {
  const normalizedContent = normalizeExternalToonFence(content);
  if (!normalizedContent.trim())
    throw new EnrichResponseError("La respuesta TOON está vacía.");
  const tables = parseToon(normalizedContent);
  if (tables.length === 0)
    throw new EnrichResponseError("La respuesta no contiene tablas TOON.");
  const seen = new Set<string>();
  let activeTable = false;
  let hasColumns = false;
  for (const rawLine of normalizedContent.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    if (line.startsWith("--- ")) {
      if (activeTable && !hasColumns) {
        throw new EnrichResponseError(
          "TOON inválido: cada tabla debe declarar sus columnas.",
        );
      }
      activeTable = true;
      hasColumns = false;
      continue;
    }
    if (!activeTable) {
      throw new EnrichResponseError(
        "TOON inválido: no puede haber contenido antes de la primera tabla.",
      );
    }
    if (!hasColumns) {
      hasColumns = true;
      continue;
    }
    if (!line.includes(" | ")) {
      throw new EnrichResponseError(
        "TOON inválido: cada fila debe pertenecer a la tabla activa.",
      );
    }
  }
  if (activeTable && !hasColumns) {
    throw new EnrichResponseError(
      "TOON inválido: cada tabla debe declarar sus columnas.",
    );
  }
  for (const table of tables) {
    if (
      !table.name ||
      seen.has(table.name) ||
      table.columns.length === 0 ||
      table.columns.some((column) => !column)
    ) {
      throw new EnrichResponseError(
        "TOON inválido: tablas o columnas duplicadas/vacías.",
      );
    }
    seen.add(table.name);
    const width = table.columns.length;
    if (table.rows.some((row) => row.length !== width))
      throw new EnrichResponseError(
        `TOON inválido: filas de ${table.name} tienen columnas incorrectas.`,
      );
  }
  return tables;
}

function normalizeExternalToonFence(content: string): string {
  const lines = content.split(/\r?\n/);
  const first = lines.findIndex((line) => line.trim().length > 0);
  const last =
    lines.length -
    1 -
    [...lines].reverse().findIndex((line) => line.trim().length > 0);

  if (
    first >= 0 &&
    last > first &&
    /^```toon\s*$/.test(lines[first].trim()) &&
    /^```\s*$/.test(lines[last].trim())
  ) {
    return lines.slice(first + 1, last).join("\n");
  }

  return content;
}

function rowIdentity(columns: string[], row: string[]): string {
  const nameIndex = columns.indexOf("Name");
  const routeIndex = columns.indexOf("RouteId");
  const idIndex = nameIndex >= 0 ? nameIndex : routeIndex >= 0 ? routeIndex : 0;
  const fileIndex = columns.indexOf("File");
  return `${row[idIndex] ?? "-"}|${fileIndex >= 0 ? (row[fileIndex] ?? "-") : "-"}`;
}

function rebuildIndex(
  contextDir: string,
  rootDir: string,
  previous: ContextIndex,
  updates: Array<{ facet: ContextFacet; table: ToonTable; changed: number }>,
): void {
  const facets = readContextFacets(contextDir, previous);
  if (previous.compact) {
    const confidence = Number(previous.meta.get("architecture_confidence"));
    const updatedTables = new Map(
      updates.map((update) => [update.facet.physicalName, update.table]),
    );
    writeCompactIndex(contextDir, {
      rootDir,
      tables: facets.map((facet) => ({
        ...(updatedTables.get(facet.physicalName) ?? facet.table),
        name: facet.physicalName,
      })),
      frameworks: previous.meta.get("frameworks") ?? "unknown",
      architecture: previous.meta.get("architecture") ?? "generic",
      architectureConfidence: Number.isFinite(confidence)
        ? confidence
        : undefined,
      architectureEvidence:
        previous.meta
          .get("architecture_evidence")
          ?.split(",")
          .filter(Boolean) ?? [],
      tablePrefix: previous.tablePrefix,
      source: previous.meta.get("source") ?? "regex",
      lastChange: previous.meta.get("last_change") ?? "-",
      newEntities:
        previous.meta.get("new_entities")?.split(",").filter(Boolean) ?? [],
    });
    return;
  }
  const replacements = new Map([
    ...facets.map((facet) => [facet.physicalName, facet.table] as const),
    ...updates.map(
      (update) =>
        [
          update.facet.physicalName,
          { ...update.table, name: update.facet.physicalName },
        ] as const,
    ),
  ]);
  const sections = previous.tables.map((table) =>
    formatToon(replacements.get(table.name) ?? table),
  );
  fs.writeFileSync(
    path.join(contextDir, "index.toon"),
    `${sections.join("\n\n")}\n`,
    "utf8",
  );
}
