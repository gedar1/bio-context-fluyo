import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  generateCommand,
  copyContextCommand,
  enrichCommand,
  copyEnrichPromptCommand,
  applyEnrichResponseCommand,
  updateCommand,
  showGraphCommand,
  showGraphForFileCommand,
  quickPickCommand,
  getContextStaleness,
} from "./commands/generate";

export function activate(context: vscode.ExtensionContext): void {
  const statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  statusBar.command = "fluyo-context.quickPick";
  statusBar.tooltip = "Fluyo Context — click for commands";
  // Check on activation too, so staleness is visible even if the user never
  // opens the graph, copies the context, or saves a file this session.
  updateStatusBar(statusBar);
  statusBar.show();

  // Re-check whenever a source file OR a .toon context file is saved — the
  // latter catches hand-enriched .toon files that never went through
  // "Enrich Context" and would otherwise silently desync from index.toon.
  const saveWatcher = vscode.workspace.onDidSaveTextDocument((doc) => {
    if (/\.(ts|tsx|js|jsx|toon)$/.test(doc.fileName)) {
      updateStatusBar(statusBar);
    }
  });

  context.subscriptions.push(
    statusBar,
    saveWatcher,
    vscode.commands.registerCommand("fluyo-context.generate", generateCommand),
    vscode.commands.registerCommand(
      "fluyo-context.copyContext",
      copyContextCommand,
    ),
    vscode.commands.registerCommand("fluyo-context.enrich", enrichCommand),
    vscode.commands.registerCommand(
      "fluyo-context.copyEnrichPrompt",
      copyEnrichPromptCommand,
    ),
    vscode.commands.registerCommand(
      "fluyo-context.applyEnrichResponse",
      applyEnrichResponseCommand,
    ),
    vscode.commands.registerCommand("fluyo-context.update", updateCommand),
    vscode.commands.registerCommand("fluyo-context.showGraph", () =>
      showGraphCommand(context),
    ),
    vscode.commands.registerCommand(
      "fluyo-context.showGraphForFile",
      (uri: vscode.Uri | undefined) => showGraphForFileCommand(context, uri),
    ),
    vscode.commands.registerCommand(
      "fluyo-context.quickPick",
      quickPickCommand,
    ),
  );
}

function updateStatusBar(bar: vscode.StatusBarItem): void {
  const config = vscode.workspace.getConfiguration("fluyo-context");
  const outputDirRel: string = config.get("outputDirectory") ?? "fluyo/context";

  const folders = vscode.workspace.workspaceFolders ?? [];
  const foldersWithContext = folders.filter((f) =>
    fs.existsSync(path.join(f.uri.fsPath, outputDirRel, "index.toon")),
  );

  if (foldersWithContext.length === 0) {
    bar.text = "$(graph) Fluyo";
    bar.tooltip = "Fluyo Context — click for commands";
    bar.backgroundColor = undefined;
    return;
  }

  // Covers both known desync causes: a hand-enriched .toon sibling that
  // never went through "Enrich Context", or source code newer than the
  // last scan/update — checked without requiring the graph or clipboard
  // commands to ever run.
  const staleFolder = foldersWithContext.find(
    (f) => getContextStaleness(f.uri.fsPath).stale,
  );

  if (staleFolder) {
    bar.text = "$(warning) Fluyo ⚡";
    bar.tooltip = "Fluyo Context — context may be stale, click to update";
    bar.backgroundColor = new vscode.ThemeColor(
      "statusBarItem.warningBackground",
    );
    return;
  }

  bar.text = "$(graph) Fluyo";
  bar.tooltip = "Fluyo Context — click for commands";
  bar.backgroundColor = undefined;
}

export function deactivate(): void {}
