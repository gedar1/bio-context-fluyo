import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import {
  ContextFacet,
  formatToon,
  readContextFacets,
  readContextIndex,
  writeCompactIndex,
  writeFacetFile,
} from "../core/ContextManifest";
import {
  ContextGeneratorService,
  GenerateResult,
} from "./ContextGeneratorService";

export interface UpdateResult extends GenerateResult {
  newEntities: string[];
  removedEntities: string[];
  lastChange: string;
}

const PURPOSE_TABLES = new Set([
  "react_components",
  "react_hooks",
  "angular_components",
  "angular_services",
  "node_controllers",
  "node_routes",
  "biocore_components",
  "biocore_application_components",
]);

export class UpdateContextService {
  constructor(private readonly rootDir: string) {}

  async update(): Promise<UpdateResult> {
    const config = vscode.workspace.getConfiguration("fluyo-context");
    const outputDirRel: string =
      config.get("outputDirectory") ?? "fluyo/context";
    const outputDir = path.join(this.rootDir, outputDirRel);

    const oldPurposeMap = readPurposeMap(outputDir);
    const oldEnrichedIds = new Set(
      [...oldPurposeMap.entries()]
        .filter(([, purpose]) => purpose !== "-")
        .map(([identity]) => identity),
    );

    const result = await new ContextGeneratorService(this.rootDir).generate();
    const oldExpertMap = readExpertReviewMap(outputDir);
    const currentIndex = readContextIndex(outputDir);
    const currentFacets = readContextFacets(outputDir, currentIndex);
    const currentIds = new Set<string>();
    const newEntities = new Set<string>();

    for (const facet of currentFacets) {
      const purposeIndex = facet.table.columns.indexOf("Purpose");
      if (purposeIndex < 0 || !isPurposeFacet(facet.logicalName)) continue;

      const updatedRows = facet.table.rows.map((row) => {
        const identity = entityIdentity(facet, row);
        currentIds.add(identity);
        const displayName = entityDisplayName(facet, row);
        const savedPurpose = oldPurposeMap.get(identity);
        const savedExpert = oldExpertMap.get(identity);
        const currentPurpose = row[purposeIndex] ?? "-";
        const updated = [...row];

        if (savedPurpose && savedPurpose !== "-" && currentPurpose === "-") {
          updated[purposeIndex] = savedPurpose;
        }
        if (savedExpert) {
          if (savedExpert.domainConceptExpert) {
            preserveExpertValue(
              updated,
              facet.table.columns,
              "DomainConcept",
              savedExpert.domainConcept,
            );
          }
          if (savedExpert.businessRuleExpert) {
            preserveExpertValue(
              updated,
              facet.table.columns,
              "BusinessRule",
              savedExpert.businessRule,
            );
          }
          preserveExpertProvenance(updated, facet.table.columns, savedExpert);
        } else {
          clearExpertValue(updated, facet.table.columns, "DomainConcept");
          clearExpertValue(updated, facet.table.columns, "BusinessRule");
          removeExpertProvenance(updated, facet.table.columns);
        }
        if (!savedPurpose || savedPurpose === "-") {
          newEntities.add(displayName);
        }
        return updated;
      });

      writeFacetFile(outputDir, facet, {
        ...facet.table,
        rows: updatedRows,
      });
    }

    const removedEntities = [...oldEnrichedIds]
      .filter((identity) => !currentIds.has(identity))
      .map((identity) => identity.split("|")[1] ?? identity);
    const lastChange = detectLastChange(this.rootDir);

    const refreshedIndex = readContextIndex(outputDir);
    const refreshedFacets = readContextFacets(outputDir, refreshedIndex);
    writeCompactIndex(outputDir, {
      rootDir: this.rootDir,
      tables: refreshedFacets.map((facet) => ({
        ...facet.table,
        name: facet.physicalName,
      })),
      frameworks: refreshedIndex.meta.get("frameworks") ?? "unknown",
      architecture: refreshedIndex.meta.get("architecture") ?? "generic",
      architectureConfidence: readNumber(
        refreshedIndex.meta.get("architecture_confidence"),
      ),
      architectureEvidence: splitList(
        refreshedIndex.meta.get("architecture_evidence"),
      ),
      errors: result.errors,
      tablePrefix: refreshedIndex.tablePrefix,
      source: refreshedIndex.meta.get("source") ?? "regex",
      lastChange,
      newEntities: [...newEntities],
    });
    regenerateEnrichPrompt(outputDir, this.rootDir);

    return {
      ...result,
      newEntities: [...newEntities],
      removedEntities,
      lastChange,
    };
  }
}

function isPurposeFacet(facetName: string): boolean {
  return PURPOSE_TABLES.has(facetName) || facetName.startsWith("biocore_");
}

type ExpertValues = {
  domainConcept: string;
  businessRule: string;
  domainConceptExpert: boolean;
  businessRuleExpert: boolean;
};

function readExpertReviewMap(outputDir: string): Map<string, ExpertValues> {
  const map = new Map<string, ExpertValues>();
  const reviewPath = path.join(outputDir, "domain-review.md");
  if (!fs.existsSync(reviewPath)) return map;

  try {
    for (const line of fs.readFileSync(reviewPath, "utf8").split(/\r?\n/)) {
      const cells = line.split("|").map((cell) => cell.trim());
      if (cells.length < 7 || !cells[2] || cells[2] === "Identity") continue;
      if (cells[6] !== "expert") continue;
      const identity = cells[2].replace(/::/g, "|");
      map.set(identity, {
        domainConcept: cells[4] || "-",
        businessRule: cells[5] || "-",
        domainConceptExpert: cells[4] !== "-" && cells[4] !== "",
        businessRuleExpert: cells[5] !== "-" && cells[5] !== "",
      });
    }
  } catch {
    /* A review file is optional and must not block Update. */
  }
  return map;
}

function clearExpertValue(
  row: string[],
  columns: string[],
  field: string,
): void {
  const index = columns.indexOf(field);
  if (index >= 0) row[index] = "-";
}

function preserveExpertValue(
  row: string[],
  columns: string[],
  field: string,
  value: string,
): void {
  const index = columns.indexOf(field);
  if (index >= 0 && value && value !== "-") row[index] = value;
}

function preserveExpertProvenance(
  row: string[],
  columns: string[],
  expert: ExpertValues,
): void {
  const index = columns.indexOf("Provenance");
  if (index < 0) return;
  const values = new Set((row[index] ?? "").split(";").filter(Boolean));
  if (expert.domainConceptExpert) values.add("DomainConcept=expert");
  if (expert.businessRuleExpert) values.add("BusinessRule=expert");
  row[index] = [...values].join(";") || "-";
}

function removeExpertProvenance(row: string[], columns: string[]): void {
  const index = columns.indexOf("Provenance");
  if (index < 0) return;
  const values = (row[index] ?? "")
    .split(";")
    .filter(
      (value) =>
        value !== "DomainConcept=expert" && value !== "BusinessRule=expert",
    );
  row[index] = values.join(";") || "-";
}

function readPurposeMap(outputDir: string): Map<string, string> {
  const index = readContextIndex(outputDir);
  const map = new Map<string, string>();

  for (const facet of readContextFacets(outputDir, index)) {
    const purposeIndex = facet.table.columns.indexOf("Purpose");
    if (purposeIndex < 0 || !isPurposeFacet(facet.logicalName)) continue;

    for (const row of facet.table.rows) {
      map.set(entityIdentity(facet, row), row[purposeIndex] ?? "-");
    }
  }

  return map;
}

function entityIdentity(facet: ContextFacet, row: string[]): string {
  const nameIndex = facet.table.columns.indexOf("Name");
  const routeIndex = facet.table.columns.indexOf("RouteId");
  const idIndex = nameIndex >= 0 ? nameIndex : routeIndex >= 0 ? routeIndex : 0;
  const fileIndex = facet.table.columns.indexOf("File");
  const id = row[idIndex] ?? "-";
  const file = fileIndex >= 0 ? (row[fileIndex] ?? "-") : "-";
  return `${facet.logicalName}|${id}|${file}`;
}

function entityDisplayName(facet: ContextFacet, row: string[]): string {
  const nameIndex = facet.table.columns.indexOf("Name");
  const routeIndex = facet.table.columns.indexOf("RouteId");
  return (
    row[nameIndex >= 0 ? nameIndex : routeIndex >= 0 ? routeIndex : 0] ?? "-"
  );
}

function readNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function splitList(value: string | undefined): string[] {
  return value && value !== "-" ? value.split(",").filter(Boolean) : [];
}

function detectLastChange(rootDir: string): string {
  try {
    const branch = execSync("git rev-parse --abbrev-ref HEAD", {
      cwd: rootDir,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
    const parts = branch.split("/");
    const slug = parts[parts.length - 1];
    if (slug && slug !== "HEAD" && slug !== "main" && slug !== "master") {
      return slug;
    }
  } catch {
    /* git unavailable */
  }

  const specsDir = findOpenSpecChanges(rootDir);
  if (specsDir) {
    try {
      const changes = fs
        .readdirSync(specsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name !== "archive")
        .sort(
          (a, b) =>
            fs.statSync(path.join(specsDir, b.name)).mtimeMs -
            fs.statSync(path.join(specsDir, a.name)).mtimeMs,
        );
      if (changes.length > 0) return changes[0].name;
    } catch {
      /* skip */
    }
  }

  return "-";
}

function findOpenSpecChanges(rootDir: string): string | null {
  let dir = path.dirname(rootDir);
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(dir, "pco-mkp-specs", "openspec", "changes");
    if (fs.existsSync(candidate)) return candidate;
    const direct = path.join(dir, "openspec", "changes");
    if (fs.existsSync(direct)) return direct;
    dir = path.dirname(dir);
  }
  return null;
}

function regenerateEnrichPrompt(outputDir: string, rootDir: string): void {
  const index = readContextIndex(outputDir);
  const facets = readContextFacets(outputDir, index).filter((facet) => {
    const purposeIndex = facet.table.columns.indexOf("Purpose");
    return (
      purposeIndex >= 0 &&
      isPurposeFacet(facet.logicalName) &&
      facet.table.rows.some((row) => (row[purposeIndex] ?? "-") === "-")
    );
  });
  const promptPath = path.join(outputDir, "_enrich.prompt.md");

  if (facets.length === 0) {
    if (fs.existsSync(promptPath)) fs.unlinkSync(promptPath);
    return;
  }

  const entityList = facets
    .flatMap((facet) =>
      facet.table.rows.map(
        (row) => `- ${facet.logicalName}: ${entityDisplayName(facet, row)}`,
      ),
    )
    .join("\n");
  const blocks = facets
    .map((facet) => formatToon({ ...facet.table, name: facet.logicalName }))
    .join("\n\n");
  const indexContent = fs.existsSync(path.join(outputDir, "index.toon"))
    ? fs.readFileSync(path.join(outputDir, "index.toon"), "utf-8")
    : "";

  const prompt = `# Fluyo: Semantic Enrichment for Kiro — ${path.basename(rootDir)}

Use this prompt directly in Kiro.
Rules for the response:
- Preserve every existing facet, row, and column exactly; do not add or remove entities.
- Modify only the value of \`Purpose\`.
- Do not alter \`Description\`, \`Params\`, \`Returns\`, \`DomainConcept\`, \`BusinessRule\`, or \`Provenance\`.
- Do not edit facet TOON files directly.
- Do not modify source files or any files other than the requested response.
- Return exactly one external TOON block fenced with \`\`\`toon, with no explanation before or after it.
- Save the response in \`fluyo/context/_enrich.response.toon\`.

## Entities
${entityList}

## Compact index
\`\`\`toon
${indexContent}\`\`\`

## Facets
\`\`\`toon
${blocks}\`\`\`
`;
  fs.writeFileSync(promptPath, prompt, "utf-8");
}
