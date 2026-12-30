import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  discoverPackageJsonPaths,
  resolveProjectSourceDirectories,
} from "../core/ProjectDiscovery";
import { TableStructure } from "../core/TableStructure";
import { Scanner } from "../core/scanners/Scanner";
import {
  collectFiles,
  ReactComponentScanner,
} from "../core/scanners/react/ReactComponentScanner";
import { ReactHookScanner } from "../core/scanners/react/ReactHookScanner";
import { AngularComponentScanner } from "../core/scanners/angular/AngularComponentScanner";
import { AngularServiceScanner } from "../core/scanners/angular/AngularServiceScanner";
import { NodeControllerScanner } from "../core/scanners/node/NodeControllerScanner";
import { NodeRouteScanner } from "../core/scanners/node/NodeRouteScanner";
import { DependencyScanner } from "../core/scanners/common/DependencyScanner";
import { RelationshipScanner } from "../core/scanners/common/RelationshipScanner";
import { SemanticRelationshipScanner } from "../core/scanners/common/SemanticRelationshipScanner";
import { AIFallbackScanner } from "./AIFallbackScanner";
import { TypeSafeFallbackScanner } from "./TypeSafeFallbackScanner";
import {
  ArchitectureProfileId,
  detectArchitectureProfile,
} from "../core/scanners/architecture/ArchitectureProfile";
import {
  formatToon,
  logicalFacetName,
  parseToon,
  writeCompactIndex,
} from "../core/ContextManifest";
import { BioCoreArchitectureScanner } from "../core/scanners/architecture/BioCoreArchitectureScanner";
import { BioCoreApplicationScanner } from "../core/scanners/architecture/BioCoreApplicationScanner";
import { BioCoreProfileScanner } from "../core/scanners/architecture/BioCoreProfileScanner";
import { BioCoreRegistryScanner } from "../core/scanners/architecture/BioCoreRegistryScanner";
import { NodeMountScanner } from "../core/scanners/node/NodeMountScanner";
import { enrichReactTables } from "./JsDocEnrichmentService";

const ENTITY_FACETS = new Set([
  "react_components",
  "react_hooks",
  "angular_components",
  "angular_services",
  "node_controllers",
  "node_routes",
  "biocore_cells",
  "biocore_profiles",
  "biocore_components",
  "biocore_application_components",
  "semantic_relationships", // Added for semantic relationship classification
]);

export interface GenerateResult {
  tablesWritten: number;
  totalRows: number;
  outputDir: string;
  errors: string[];
}

type Frameworks = { react: boolean; angular: boolean; node: boolean };

export class ContextGeneratorService {
  constructor(private readonly rootDir: string) {}

  async generate(): Promise<GenerateResult> {
    const config = vscode.workspace.getConfiguration("fluyo-context");
    const configuredScanDirs: string[] = config.get("scanDirectories") ?? [
      "src",
      "react",
      "app",
      "lib",
    ];
    const outputDirRel: string =
      config.get("outputDirectory") ?? "fluyo/context";
    const tablePrefix: string = config.get("tablePrefix") ?? "";

    const outputDir = path.join(this.rootDir, outputDirRel);
    const errors: string[] = [];
    const scanDirs = resolveProjectSourceDirectories(
      this.rootDir,
      configuredScanDirs,
    );
    const frameworks = detectFrameworks(this.rootDir, scanDirs);
    const requestedProfile: string =
      config.get("architectureProfile") ?? "auto";
    const architecture = detectArchitectureProfile(
      this.rootDir,
      scanDirs,
      requestedProfile,
    );
    const scanners = buildScanners(frameworks, architecture.profile);

    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    const tables: TableStructure[] = [];
    for (const scanner of scanners) {
      try {
        const result = await scanner.scan(this.rootDir, scanDirs);
        errors.push(...result.errors);
        if (!result.table.isEmpty()) {
          if (tablePrefix) {
            result.table.name = `${tablePrefix}${result.table.name}`;
          }
          tables.push(result.table);
          writeFacetTable(outputDir, result.table);
        }
      } catch (err) {
        errors.push(
          `Scanner ${scanner.facetName} failed: ${(err as Error).message}`,
        );
      }
    }

    let source = "regex";
    const entityRows = tables
      .filter((table) =>
        ENTITY_FACETS.has(logicalFacetName(table.name, tablePrefix)),
      )
      .reduce((sum, table) => sum + table.rows.length, 0);

    if (entityRows === 0) {
      let models: readonly vscode.LanguageModelChat[] = [];
      try {
        models = await vscode.lm.selectChatModels({ vendor: "copilot" });
      } catch {
        /* unavailable */
      }

      if (models.length > 0) {
        // Check if TypeSafe is enabled and has API key
        const enableSemantic: boolean =
          config.get("enableSemanticScanning") ?? true;
        const apiKey: string | undefined = config.get("typesafeApiKey");
        const allowProjectData: boolean =
          config.get("typesafeAllowProjectData") ?? false;
        const useClassificationMode: string =
          config.get("fallbackClassificationMode") ?? "auto";

        let result;

        // TypeSafe is opt-in beyond the API key because this sends project data externally.
        if (
          enableSemantic &&
          allowProjectData &&
          apiKey &&
          useClassificationMode !== "llm-only"
        ) {
          // Use TypeSafeFallbackScanner (fast, cheap, structured)
          const tsScanner = new TypeSafeFallbackScanner();
          result = await tsScanner.scan(this.rootDir, scanDirs, models);
          source =
            result.source === "typesafe" ? "typesafe-fallback" : "ai-fallback";
        } else {
          // Use traditional LLM fallback
          const fallback = new AIFallbackScanner();
          result = await fallback.scan(this.rootDir, scanDirs, models);
          source = "ai-fallback";
        }

        errors.push(...result.errors);
        if (result.toonContent) {
          const fallbackTables = writeAIFallbackToon(
            outputDir,
            result.toonContent,
            errors,
            tablePrefix,
          );
          for (const fallbackTable of fallbackTables) {
            const existingIndex = tables.findIndex(
              (table) =>
                logicalFacetName(table.name, tablePrefix) ===
                logicalFacetName(fallbackTable.name, tablePrefix),
            );
            if (existingIndex >= 0) tables[existingIndex] = fallbackTable;
            else tables.push(fallbackTable);
          }
        }
      }
    }

    const enrichment = await enrichReactTables(
      this.rootDir,
      tables,
      tablePrefix,
    );
    tables.splice(0, tables.length, ...enrichment.tables);
    errors.push(...enrichment.warnings);
    // Enrichment runs after discovery, so only the final tables are persisted.
    for (const table of tables) writeFacetTable(outputDir, table);
    writeDomainReviewTemplate(outputDir, tables, tablePrefix);

    writeCompactIndex(outputDir, {
      rootDir: this.rootDir,
      tables,
      frameworks: frameworkList(frameworks),
      architecture: architecture.profile,
      architectureConfidence: architecture.confidence,
      architectureEvidence: architecture.evidence,
      errors,
      tablePrefix,
      source,
    });
    writeEnrichPrompt(outputDir, this.rootDir, tables, tablePrefix);

    const totalRows = tables.reduce((sum, table) => sum + table.rows.length, 0);
    return { tablesWritten: tables.length + 1, totalRows, outputDir, errors };
  }
}

type PackageJson = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

function detectFrameworks(rootDir: string, scanDirs: string[]): Frameworks {
  const result = { react: false, angular: false, node: false };
  let hasUnreadableManifest = false;

  for (const pkgPath of discoverPackageJsonPaths(rootDir)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as PackageJson;
      const dependencies = { ...pkg.dependencies, ...pkg.devDependencies };
      result.react ||= "react" in dependencies || "react-dom" in dependencies;
      result.angular ||= "@angular/core" in dependencies;
      result.node ||=
        "@nestjs/core" in dependencies ||
        "express" in dependencies ||
        "fastify" in dependencies ||
        "koa" in dependencies;
    } catch {
      hasUnreadableManifest = true;
    }
  }

  if (!result.react) {
    result.react = hasSourceFiles(rootDir, scanDirs, [".tsx", ".jsx"]);
  }
  if (hasUnreadableManifest) result.react = result.angular = result.node = true;
  return result;
}

function hasSourceFiles(
  rootDir: string,
  scanDirs: string[],
  extensions: string[],
): boolean {
  const errors: string[] = [];
  return scanDirs.some(
    (dir) =>
      collectFiles(path.resolve(rootDir, dir), extensions, errors).length > 0,
  );
}

function buildScanners(
  fw: Frameworks,
  architecture: ArchitectureProfileId,
): Scanner[] {
  const scanners: Scanner[] = [new DependencyScanner()];

  if (fw.react) {
    scanners.push(new ReactComponentScanner(), new ReactHookScanner());
  }
  if (fw.angular) {
    scanners.push(new AngularComponentScanner(), new AngularServiceScanner());
  }
  if (fw.node) {
    scanners.push(new NodeControllerScanner(), new NodeRouteScanner());
  }

  if (architecture === "biocore") {
    scanners.push(
      new BioCoreRegistryScanner(),
      new BioCoreProfileScanner(),
      new BioCoreArchitectureScanner(),
    );
  } else if (architecture === "biocore-application") {
    scanners.push(new BioCoreApplicationScanner(), new NodeMountScanner());
  }

  // Add semantic relationship scanner if enabled and API key is configured
  const config = vscode.workspace.getConfiguration("fluyo-context");
  const enableSemantic: boolean = config.get("enableSemanticScanning") ?? true;
  const apiKey: string | undefined = config.get("typesafeApiKey");
  const allowProjectData: boolean =
    config.get("typesafeAllowProjectData") ?? false;

  if (enableSemantic && apiKey && allowProjectData) {
    scanners.push(new SemanticRelationshipScanner({ useSemantic: true }));
  } else {
    // Fall back to basic relationship scanner
    scanners.push(new RelationshipScanner());
  }

  return scanners;
}

function frameworkList(frameworks: Frameworks): string {
  return (
    Object.entries(frameworks)
      .filter(([, enabled]) => enabled)
      .map(([name]) => name)
      .join(",") || "unknown"
  );
}

function writeFacetTable(outputDir: string, table: TableStructure): void {
  fs.writeFileSync(
    path.join(outputDir, `${table.name}.toon`),
    `${table.toToon()}\n`,
    "utf-8",
  );
}

function writeEnrichPrompt(
  outputDir: string,
  rootDir: string,
  tables: TableStructure[],
  tablePrefix: string,
): void {
  const enrichable = tables.filter((table) => {
    const logicalName = logicalFacetName(table.name, tablePrefix);
    const purposeIndex = table.columns.indexOf("Purpose");
    return (
      purposeIndex >= 0 &&
      /(components|hooks|services|controllers|routes)/.test(logicalName) &&
      table.rows.some((row) => (row[purposeIndex] ?? "-") === "-")
    );
  });
  const promptPath = path.join(outputDir, "_enrich.prompt.md");

  if (enrichable.length === 0) {
    if (fs.existsSync(promptPath)) fs.unlinkSync(promptPath);
    return;
  }

  const indexPath = path.join(outputDir, "index.toon");
  const indexContent = fs.existsSync(indexPath)
    ? fs.readFileSync(indexPath, "utf-8")
    : "";
  const blocks = enrichable
    .map((table) =>
      formatToon({
        name: logicalFacetName(table.name, tablePrefix),
        columns: table.columns,
        rows: table.rows,
      }),
    )
    .join("\n\n");
  const entityList = enrichable
    .flatMap((table) => {
      const nameColumn = table.columns.indexOf("Name");
      const routeColumn = table.columns.indexOf("RouteId");
      const nameIndex =
        nameColumn >= 0 ? nameColumn : routeColumn >= 0 ? routeColumn : 0;
      return table.rows.map(
        (row) =>
          `- ${logicalFacetName(table.name, tablePrefix)}: ${row[nameIndex] ?? "-"}`,
      );
    })
    .join("\n");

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
- 1 sentence, business-focused (what problem it solves, not how it works)
- Max 80 characters
- Use \`-\` only for pure config/utility files with no business purpose
- Do not return meta, facet_stats, or architecture_summary

## Entities to enrich
${entityList}

## Compact context index
\`\`\`toon
${indexContent}\`\`\`

## Facet blocks
\`\`\`toon
${blocks}\`\`\`
`;

  fs.writeFileSync(promptPath, prompt, "utf-8");
}

function writeDomainReviewTemplate(
  outputDir: string,
  tables: TableStructure[],
  tablePrefix: string,
): void {
  const reviewPath = path.join(outputDir, "domain-review.md");
  const existing = fs.existsSync(reviewPath)
    ? fs.readFileSync(reviewPath, "utf8")
    : "";
  const existingRows = new Map<string, string>();
  for (const line of existing.split(/\r?\n/)) {
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length >= 7 && cells[2] && cells[2] !== "Identity") {
      existingRows.set(cells[2], line);
    }
  }
  const rows = tables
    .filter((table) =>
      ["react_components", "react_hooks"].includes(
        logicalFacetName(table.name, tablePrefix),
      ),
    )
    .flatMap((table) => {
      const logicalName = logicalFacetName(table.name, tablePrefix);
      const name = table.columns.indexOf("Name");
      const file = table.columns.indexOf("File");
      return table.rows.map((row) => {
        const identity = `${logicalName}::${row[name] ?? "-"}::${row[file] ?? "-"}`;
        return (
          existingRows.get(identity) ??
          `| ${logicalName} | ${identity} | ${row[file] ?? "-"} | - | - | pending |`
        );
      });
    });
  fs.writeFileSync(
    reviewPath,
    `# Domain review\n\nThis file is a pending proposal generated from the current React component and hook rows.\n\nReview flow: Generate creates or adds rows, a domain expert edits DomainConcept and BusinessRule, and changes Status to \`expert\`. Update then applies only rows explicitly marked \`expert\` by identity \`facet|Name|File\`; \`pending\` rows never become ontology authority. Enrich/Copilot may update Purpose only. JSDoc failures and unavailable symbol providers do not block Generate.\n\n| Facet | Identity | File | DomainConcept | BusinessRule | Status |\n|---|---|---|---|---|---|\n${rows.join("\n")}\n`,
    "utf8",
  );
}

function writeAIFallbackToon(
  outputDir: string,
  toonContent: string,
  errors: string[],
  tablePrefix: string,
): TableStructure[] {
  const written: TableStructure[] = [];
  const parsed = parseToon(toonContent);

  for (const table of parsed) {
    if (
      !table.name ||
      ["meta", "facet_stats", "architecture_summary"].includes(table.name)
    ) {
      continue;
    }

    const physicalName =
      tablePrefix && table.name.startsWith(tablePrefix)
        ? table.name
        : `${tablePrefix}${table.name}`;
    const outputTable = new TableStructure(
      physicalName,
      table.columns,
      table.rows,
    );
    try {
      writeFacetTable(outputDir, outputTable);
      written.push(outputTable);
    } catch (err) {
      errors.push(
        `Failed to write ${outputTable.name}.toon: ${(err as Error).message}`,
      );
    }
  }

  return written;
}
