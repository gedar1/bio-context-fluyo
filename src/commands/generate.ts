import * as vscode from "vscode";
import * as path from "node:path";
import * as fs from "node:fs";
import { ContextGeneratorService } from "../services/ContextGeneratorService";
import { UpdateContextService } from "../services/UpdateContextService";
import {
  applyEnrichResponse,
  EnrichResponseError,
} from "../services/EnrichResponseService";
import { GraphPanel } from "../core/GraphPanel";
import { checkContextStaleness, StalenessInfo } from "../core/StalenessCheck";
import {
  ContextFacet,
  logicalFacetName,
  parseToon,
  readContextFacets,
  readContextIndex,
  writeCompactIndex,
  writeFacetFile,
} from "../core/ContextManifest";

export async function generateCommand(): Promise<void> {
  const rootDir = await pickWorkspaceFolder();
  if (!rootDir) return;

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Fluyo Context: Scanning project...",
      cancellable: false,
    },
    async () => {
      const service = new ContextGeneratorService(rootDir);
      const result = await service.generate();

      if (result.errors.length > 0) {
        vscode.window
          .showWarningMessage(
            `Fluyo Context: ${result.tablesWritten} files · ${result.totalRows} rows · ${result.errors.length} warnings`,
            "Show Output",
          )
          .then((choice) => {
            if (choice === "Show Output") {
              vscode.window.showInformationMessage(
                result.errors.slice(0, 5).join("\n"),
              );
            }
          });
      } else {
        vscode.window.showInformationMessage(
          `Fluyo Context: ${result.tablesWritten} files · ${result.totalRows} rows → ${result.outputDir}`,
        );
      }
    },
  );
}

export async function copyContextCommand(): Promise<void> {
  const rootDir = await pickWorkspaceFolder();
  if (!rootDir) return;

  const config = vscode.workspace.getConfiguration("fluyo-context");
  const outputDirRel: string = config.get("outputDirectory") ?? "fluyo/context";
  const indexPath = path.join(rootDir, outputDirRel, "index.toon");

  if (!fs.existsSync(indexPath)) {
    const run = await vscode.window.showWarningMessage(
      "No index.toon found. Generate context first?",
      "Generate",
    );
    if (run === "Generate") await generateCommand();
    return;
  }

  const contextDir = path.join(rootDir, outputDirRel);
  const proceed = await confirmIfStale(rootDir, contextDir);
  if (!proceed) return;

  const content = fs.readFileSync(indexPath, "utf-8");
  await vscode.env.clipboard.writeText(content);
  vscode.window.showInformationMessage(
    `Fluyo Context: index.toon copied to clipboard (${content.length} chars)`,
  );
}

export async function copyEnrichPromptCommand(): Promise<void> {
  const rootDir = await pickWorkspaceFolder();
  if (!rootDir) return;
  const outputDirRel: string =
    vscode.workspace.getConfiguration("fluyo-context").get("outputDirectory") ??
    "fluyo/context";
  const promptPath = path.join(rootDir, outputDirRel, "_enrich.prompt.md");
  if (!fs.existsSync(promptPath)) {
    vscode.window.showWarningMessage(
      "Fluyo Context: No _enrich.prompt.md found. Generate or update context first.",
    );
    return;
  }
  const content = fs.readFileSync(promptPath, "utf-8");
  await vscode.env.clipboard.writeText(content);
  vscode.window.showInformationMessage(
    `Fluyo Context: _enrich.prompt.md copied to clipboard (${content.length} chars).`,
  );
}

export async function applyEnrichResponseCommand(): Promise<void> {
  const rootDir = await pickWorkspaceFolder();
  if (!rootDir) return;
  const outputDirRel: string =
    vscode.workspace.getConfiguration("fluyo-context").get("outputDirectory") ??
    "fluyo/context";
  const contextDir = path.join(rootDir, outputDirRel);
  const responsePath = path.join(contextDir, "_enrich.response.toon");
  if (!fs.existsSync(responsePath)) {
    vscode.window.showWarningMessage(
      "Fluyo Context: No _enrich.response.toon found. Save Kiro's response there first.",
    );
    return;
  }
  try {
    const summary = applyEnrichResponse(
      contextDir,
      rootDir,
      fs.readFileSync(responsePath, "utf-8"),
    );
    vscode.window.showInformationMessage(
      `Fluyo Context: Applied ${summary.changed} Purpose changes in ${summary.tables} facets (${summary.rows} rows).`,
    );
  } catch (error) {
    const message =
      error instanceof EnrichResponseError
        ? error.message
        : (error as Error).message;
    vscode.window.showErrorMessage(
      `Fluyo Context: Response rejected; no context files were changed. ${message}`,
    );
  }
}

export async function enrichCommand(): Promise<void> {
  const rootDir = await pickWorkspaceFolder();
  if (!rootDir) return;

  const config = vscode.workspace.getConfiguration("fluyo-context");
  const outputDirRel: string = config.get("outputDirectory") ?? "fluyo/context";
  const contextDir = path.join(rootDir, outputDirRel);
  const promptPath = path.join(contextDir, "_enrich.prompt.md");
  const indexPath = path.join(contextDir, "index.toon");

  if (!fs.existsSync(promptPath)) {
    const run = await vscode.window.showWarningMessage(
      "No _enrich.prompt.md found. Generate context first?",
      "Generate",
    );
    if (run === "Generate") await generateCommand();
    return;
  }

  // Try automatic enrichment via VS Code LM API (Copilot)
  let models: readonly vscode.LanguageModelChat[] = [];
  try {
    models = await vscode.lm.selectChatModels({ vendor: "copilot" });
  } catch {
    // LM API unavailable — fall through to manual mode
  }

  if (models.length === 0) {
    const doc = await vscode.workspace.openTextDocument(promptPath);
    await vscode.window.showTextDocument(doc);
    vscode.window.showInformationMessage(
      "Copilot not available. Copy the prompt and paste it in Copilot Chat to enrich the Purpose column.",
    );
    return;
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Fluyo Context: Enriching with Copilot...",
      cancellable: false,
    },
    async () => {
      const promptContent = fs.readFileSync(promptPath, "utf-8");
      const model = models[0];
      const messages = [vscode.LanguageModelChatMessage.User(promptContent)];

      let raw = "";
      try {
        const req = await model.sendRequest(messages, {});
        for await (const chunk of req.stream) {
          if (chunk instanceof vscode.LanguageModelTextPart) raw += chunk.value;
        }
      } catch (err) {
        vscode.window.showErrorMessage(
          `Fluyo Context: Enrichment failed — ${(err as Error).message}`,
        );
        return;
      }

      // Compact indices receive updated facet blocks. Existing full indices keep
      // the legacy behavior so the local projects already using them continue to work.
      const toonMatch =
        raw.match(/```(?:toon)?\n([\s\S]+?)```/) ??
        raw.match(/(---\s+\w[\s\S]+)/);
      if (!toonMatch) {
        vscode.window.showErrorMessage(
          "Fluyo Context: Could not parse enriched TOON from Copilot response.",
        );
        return;
      }

      const responsePath = path.join(contextDir, "_enrich.response.toon");
      fs.writeFileSync(responsePath, toonMatch[1].trim() + "\n", "utf-8");
      vscode.window.showInformationMessage(
        "Fluyo Context: Response saved to _enrich.response.toon. Review it, then run Apply Enrich Response.",
      );
    },
  );
}

function applyCompactEnrichment(
  contextDir: string,
  index: ReturnType<typeof readContextIndex>,
  responseTables: ReturnType<typeof parseToon>,
): number {
  const targets = new Map(
    readContextFacets(contextDir, index).map((facet) => [
      facet.logicalName,
      facet,
    ]),
  );
  let updatedCount = 0;

  for (const response of responseTables) {
    const logicalName = logicalFacetName(response.name, index.tablePrefix);
    const target = targets.get(logicalName);
    const purposeIndex = response.columns.indexOf("Purpose");
    if (!target || purposeIndex < 0) continue;

    const targetPurposeIndex = target.table.columns.indexOf("Purpose");
    if (targetPurposeIndex < 0) continue;
    const responseRows = new Map(
      response.rows.map((row) => [rowIdentity(response.columns, row), row]),
    );
    let changed = false;
    const rows = target.table.rows.map((row) => {
      const enriched = responseRows.get(rowIdentity(target.table.columns, row));
      const purpose = enriched?.[purposeIndex];
      if (!purpose || purpose === "-") return row;
      if (row[targetPurposeIndex] === purpose) return row;
      const updated = [...row];
      updated[targetPurposeIndex] = purpose;
      changed = true;
      return updated;
    });

    if (changed) {
      writeFacetFile(contextDir, target, { ...target.table, rows });
      updatedCount += 1;
    }
  }

  return updatedCount;
}

function rowIdentity(columns: string[], row: string[]): string {
  const nameIndex = columns.indexOf("Name");
  const routeIndex = columns.indexOf("RouteId");
  const idIndex = nameIndex >= 0 ? nameIndex : routeIndex >= 0 ? routeIndex : 0;
  const fileIndex = columns.indexOf("File");
  return `${row[idIndex] ?? "-"}|${fileIndex >= 0 ? (row[fileIndex] ?? "-") : "-"}`;
}

function rebuildCompactIndex(
  contextDir: string,
  rootDir: string,
  previous: ReturnType<typeof readContextIndex>,
): void {
  const current = readContextIndex(contextDir);
  const facets = readContextFacets(contextDir, current);
  const confidence = Number(previous.meta.get("architecture_confidence"));
  writeCompactIndex(contextDir, {
    rootDir,
    tables: facets.map((facet) => ({
      ...facet.table,
      name: facet.physicalName,
    })),
    frameworks: previous.meta.get("frameworks") ?? "unknown",
    architecture: previous.meta.get("architecture") ?? "generic",
    architectureConfidence: Number.isFinite(confidence)
      ? confidence
      : undefined,
    architectureEvidence:
      previous.meta.get("architecture_evidence")?.split(",").filter(Boolean) ??
      [],
    tablePrefix: previous.tablePrefix,
    source: previous.meta.get("source") ?? "regex",
    lastChange: previous.meta.get("last_change") ?? "-",
    newEntities: previous.meta.get("new_entities")
      ? previous.meta.get("new_entities")!.split(",").filter(Boolean)
      : [],
  });
}

function applyLegacyPurposeEnrichment(
  contextDir: string,
  index: ReturnType<typeof readContextIndex>,
  responseTables: ReturnType<typeof parseToon>,
): number {
  const targets = new Map(
    readContextFacets(contextDir, index).map((facet) => [
      facet.logicalName,
      facet,
    ]),
  );
  let updatedCount = 0;
  for (const response of responseTables) {
    const target = targets.get(
      logicalFacetName(response.name, index.tablePrefix),
    );
    const responsePurpose = response.columns.indexOf("Purpose");
    const targetPurpose = target?.table.columns.indexOf("Purpose") ?? -1;
    if (!target || responsePurpose < 0 || targetPurpose < 0) continue;
    const responseRows = new Map(
      response.rows.map((row) => [rowIdentity(response.columns, row), row]),
    );
    let changed = false;
    const rows = target.table.rows.map((row) => {
      const purpose = responseRows.get(
        rowIdentity(target.table.columns, row),
      )?.[responsePurpose];
      if (!purpose || purpose === "-" || row[targetPurpose] === purpose)
        return row;
      const updated = [...row];
      updated[targetPurpose] = purpose;
      changed = true;
      return updated;
    });
    if (changed) {
      writeFacetFile(contextDir, target, { ...target.table, rows });
      updatedCount++;
    }
  }
  return updatedCount;
}

// Legacy indexes are updated through the same field allow-list as compact indexes.
function syncIndividualToons(contextDir: string, indexContent: string): void {
  const sections = indexContent.split(/\n(?=---\s)/);

  for (const section of sections) {
    const nameMatch = /^---\s+(\S+)/.exec(section.trim());
    if (!nameMatch) continue;
    const tableName = nameMatch[1];
    if (tableName === "meta") continue; // meta has no standalone file

    const filePath = path.join(contextDir, `${tableName}.toon`);
    // Create new entity tables as well as updating existing ones so that a
    // later Update Context rebuild keeps the enriched data in index.toon.
    fs.writeFileSync(filePath, section.trim() + "\n", "utf-8");
  }
}

export async function updateCommand(): Promise<void> {
  const rootDir = await pickWorkspaceFolder();
  if (!rootDir) return;

  const config = vscode.workspace.getConfiguration("fluyo-context");
  const outputDirRel: string = config.get("outputDirectory") ?? "fluyo/context";
  const indexPath = path.join(rootDir, outputDirRel, "index.toon");

  if (!fs.existsSync(indexPath)) {
    const run = await vscode.window.showWarningMessage(
      "No index.toon found. Run Generate first to create the initial context.",
      "Generate",
    );
    if (run === "Generate") await generateCommand();
    return;
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Fluyo Context: Updating context...",
      cancellable: false,
    },
    async () => {
      const service = new UpdateContextService(rootDir);
      const result = await service.update();

      const newMsg =
        result.newEntities.length > 0
          ? ` · ${result.newEntities.length} new (${result.newEntities.slice(0, 3).join(", ")}${result.newEntities.length > 3 ? "..." : ""})`
          : "";
      const changeMsg =
        result.lastChange !== "-" ? ` · change: ${result.lastChange}` : "";

      if (result.newEntities.length > 0) {
        vscode.window
          .showInformationMessage(
            `Fluyo Context: Updated${newMsg}${changeMsg}`,
            "Enrich new",
          )
          .then((choice) => {
            if (choice === "Enrich new") enrichCommand();
          });
      } else {
        vscode.window.showInformationMessage(
          `Fluyo Context: Up to date — ${result.totalRows} rows${changeMsg}`,
        );
      }
    },
  );
}

export async function showGraphCommand(
  context: vscode.ExtensionContext,
): Promise<void> {
  const rootDir = await pickWorkspaceFolder();
  if (!rootDir) return;

  const config = vscode.workspace.getConfiguration("fluyo-context");
  const outputDirRel: string = config.get("outputDirectory") ?? "fluyo/context";
  const contextDir = path.join(rootDir, outputDirRel);
  const indexPath = path.join(contextDir, "index.toon");

  if (!fs.existsSync(indexPath)) {
    const run = await vscode.window.showWarningMessage(
      "No index.toon found. Generate context first?",
      "Generate",
    );
    if (run === "Generate") await generateCommand();
    return;
  }

  const proceed = await confirmIfStale(rootDir, contextDir);
  if (!proceed) return;

  GraphPanel.show(context, contextDir);
}

// Opens the relationship graph focused on the entity type of the .toon file
// that was right-clicked (e.g. react_hooks.toon → highlights react_hooks
// nodes and pre-filters the sidebar), while still loading the full
// index.toon so relationships to other facets remain visible.
export async function showGraphForFileCommand(
  context: vscode.ExtensionContext,
  uri: vscode.Uri | undefined,
): Promise<void> {
  if (!uri) {
    vscode.window.showErrorMessage(
      "Fluyo Context: Right-click a .toon file to show its graph.",
    );
    return;
  }

  const contextDir = path.dirname(uri.fsPath);
  const indexPath = path.join(contextDir, "index.toon");

  if (!fs.existsSync(indexPath)) {
    vscode.window.showWarningMessage(
      "Fluyo Context: No index.toon found next to this file. Generate context first.",
    );
    return;
  }

  const rootDir = resolveRootDirFromContextDir(contextDir);
  const proceed = await confirmIfStale(rootDir, contextDir);
  if (!proceed) return;

  const focusType = resolveFocusType(contextDir, uri.fsPath);
  GraphPanel.show(context, contextDir, focusType);
}

// contextDir is rootDir/<outputDirectory>; outputDirectory may itself be
// nested (default "fluyo/context"), so walk up until we are outside it.
function resolveRootDirFromContextDir(contextDir: string): string {
  const config = vscode.workspace.getConfiguration("fluyo-context");
  const outputDirRel: string = config.get("outputDirectory") ?? "fluyo/context";
  const depth = outputDirRel.split(/[\\/]/).filter(Boolean).length;

  let rootDir = contextDir;
  for (let i = 0; i < depth; i++) rootDir = path.dirname(rootDir);
  return rootDir;
}

// Non-interactive staleness check shared with the status bar indicator, so
// staleness is visible even if the user never opens the graph or copies the
// context — the two commands that used to be the only places this ran.
export function getContextStaleness(rootDir: string): StalenessInfo {
  const config = vscode.workspace.getConfiguration("fluyo-context");
  const outputDirRel: string = config.get("outputDirectory") ?? "fluyo/context";
  const scanDirs: string[] = config.get("scanDirectories") ?? [
    "src",
    "react",
    "app",
    "lib",
  ];
  const contextDir = path.join(rootDir, outputDirRel);
  return checkContextStaleness(rootDir, contextDir, scanDirs);
}

// Warns when index.toon is out of sync with either a hand-enriched sibling
// .toon file or newer source code, and lets the user open the graph anyway,
// refresh first, or cancel. Returns whether to proceed opening the graph.
async function confirmIfStale(
  rootDir: string,
  contextDir: string,
): Promise<boolean> {
  const config = vscode.workspace.getConfiguration("fluyo-context");
  const scanDirs: string[] = config.get("scanDirectories") ?? [
    "src",
    "react",
    "app",
    "lib",
  ];

  const staleness = checkContextStaleness(rootDir, contextDir, scanDirs);
  if (!staleness.stale) return true;

  const choice = await vscode.window.showWarningMessage(
    `Fluyo Context: Context may be stale — ${staleness.reason}`,
    "Update Now",
    "Show Anyway",
  );

  if (choice === "Update Now") {
    const service = new UpdateContextService(rootDir);
    await service.update();
    return true;
  }

  return choice === "Show Anyway";
}

// Maps a .toon filename back to its table name, accounting for an optional
// configured tablePrefix (e.g. "app_react_hooks.toon" → "react_hooks").
function resolveFocusType(contextDir: string, filePath: string): string {
  const fileBase = path.basename(filePath, ".toon");
  const config = vscode.workspace.getConfiguration("fluyo-context");
  const tablePrefix: string = config.get("tablePrefix") ?? "";

  if (tablePrefix && fileBase.startsWith(tablePrefix)) {
    return fileBase.slice(tablePrefix.length);
  }

  return fileBase;
}

async function pickWorkspaceFolder(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    vscode.window.showErrorMessage("Fluyo Context: No workspace folder open.");
    return undefined;
  }

  if (folders.length === 1) return folders[0].uri.fsPath;

  const items = folders.map((f) => ({
    label: f.name,
    description: f.uri.fsPath,
    folder: f,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "Select project to scan",
  });

  return picked?.folder.uri.fsPath;
}

export async function quickPickCommand(): Promise<void> {
  const items = [
    {
      label: "$(refresh) Generate Project Context",
      detail: "Full scan — use for first time or after major refactor",
      cmd: "fluyo-context.generate",
    },
    {
      label: "$(sync) Update Project Context",
      detail: "Smart re-scan — preserves enriched Purpose values",
      cmd: "fluyo-context.update",
    },
    {
      label: "$(sparkle) Enrich Context (Semantic)",
      detail: "Fill Purpose column via Copilot AI",
      cmd: "fluyo-context.enrich",
    },
    {
      label: "$(clippy) Copy Enrich Prompt to Clipboard",
      detail:
        "Copy _enrich.prompt.md to Kiro, then save its response in _enrich.response.toon",
      cmd: "fluyo-context.copyEnrichPrompt",
    },
    {
      label: "$(check) Apply Enrich Response",
      detail: "Validate _enrich.response.toon and apply only Purpose changes",
      cmd: "fluyo-context.applyEnrichResponse",
    },
    {
      label: "$(graph) Show Relationship Graph",
      detail: "Explore relationships between context facets",
      cmd: "fluyo-context.showGraph",
    },
    {
      label: "$(clippy) Copy Context to Clipboard",
      detail: "Copy index.toon for use in Copilot Chat",
      cmd: "fluyo-context.copyContext",
    },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "Fluyo Context — select command",
    matchOnDetail: true,
  });

  if (picked) vscode.commands.executeCommand(picked.cmd);
}
