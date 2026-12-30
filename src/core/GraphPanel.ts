import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { readContextFacets, readContextIndex } from "./ContextManifest";

interface GraphNode {
  id: string;
  label: string;
  type: string;
  purpose: string;
  file: string;
  extra: string;
}

interface GraphEdge {
  from: string;
  to: string;
  relation: string;
  confidence?: number; // Add confidence score from TypeSafe
}

interface GraphPayload {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

interface GraphData extends GraphPayload {
  project: string;
  focusType?: string;
}

// Entity table names that become graph nodes
const ENTITY_TABLES = new Set([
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
]);

const ARCHITECTURE_COMPONENT_TABLES = new Set([
  "biocore_components",
  "biocore_application_components",
]);

const HIGH_LEVEL_BIOCORE_LAYERS = new Set([
  "Cortex",
  "Orchestrator",
  "Organism",
  "Cell",
  "Molecule",
  "Server",
  "Strategy",
]);

export class GraphPanel {
  private static panel: vscode.WebviewPanel | undefined;

  static show(
    context: vscode.ExtensionContext,
    contextDir: string,
    focusType?: string,
  ): void {
    const data = buildGraphData(contextDir);
    if (focusType && ENTITY_TABLES.has(focusType)) {
      data.focusType = focusType;
    }

    if (GraphPanel.panel) {
      GraphPanel.panel.reveal();
    } else {
      GraphPanel.panel = vscode.window.createWebviewPanel(
        "fluyo-context.graph",
        `Fluyo Graph: ${data.project}`,
        vscode.ViewColumn.Active,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [
            vscode.Uri.joinPath(context.extensionUri, "media"),
          ],
        },
      );
      GraphPanel.panel.onDidDispose(() => {
        GraphPanel.panel = undefined;
      });
    }

    GraphPanel.panel.title = `Fluyo Graph: ${data.project}`;

    const sendTheme = () => {
      const kind = vscode.window.activeColorTheme.kind;
      GraphPanel.panel?.webview.postMessage({
        type: "theme",
        dark: kind !== 1,
      });
    };
    sendTheme();
    const themeDisposable =
      vscode.window.onDidChangeActiveColorTheme(sendTheme);
    GraphPanel.panel.onDidDispose(() => {
      themeDisposable.dispose();
      GraphPanel.panel = undefined;
    });

    const webview = GraphPanel.panel.webview;
    const mediaUri = vscode.Uri.joinPath(context.extensionUri, "media");
    const viewerJsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(mediaUri, "graph-viewer.js"),
    );
    const viewerCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(mediaUri, "graph-viewer.css"),
    );
    const nonce = getNonce();

    webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <link rel="stylesheet" href="${viewerCssUri}">
  <title>Fluyo Graph</title>
</head>
<body>
  <div id="container">
    <div id="toolbar">
      <button id="btnFit" title="Fit all nodes to view">⊡ Fit</button>
      <button id="btnZoomIn" title="Zoom in">＋</button>
      <button id="btnZoomOut" title="Zoom out">－</button>
      <button id="btnAnimate" title="Animate the force-directed layout">▶ Animate</button>
      <button id="btnReset" title="Reset to the initial layout">↺ Reset</button>
      <span class="sep"></span>
      <span id="info"></span>
      <span class="spacer"></span>
      <div id="legend"></div>
    </div>
    <div id="canvas-wrap">
      <canvas id="cv"></canvas>
    </div>
  </div>
  <div id="tooltip"></div>
  <script nonce="${nonce}">
    window.__GRAPH__ = ${serializeForHtmlScript(data)};
  </script>
  <script nonce="${nonce}" src="${viewerJsUri}"></script>
</body>
</html>`;
  }
}

function serializeForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function buildGraphData(contextDir: string): GraphData {
  const indexPath = path.join(contextDir, "index.toon");
  const project = path.basename(path.dirname(path.dirname(contextDir)));

  if (!fs.existsSync(indexPath)) {
    return { nodes: [], edges: [], project };
  }

  const contextIndex = readContextIndex(contextDir);
  const graphFacets = new Set([...ENTITY_TABLES, "relationships"]);
  const tables = readContextFacets(contextDir, contextIndex, graphFacets).map(
    (facet) => facet.table,
  );
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const nodeIds = new Set<string>();

  // Labels are kept separate from IDs so route nodes can use stable IDs
  // without making the graph unreadable.
  const entityLabels = new Map<string, string>();
  const entityMeta = new Map<string, Omit<GraphNode, "id" | "label">>();

  for (const table of tables) {
    if (!ENTITY_TABLES.has(table.name)) continue;

    if (table.name === "node_routes") {
      const routeIdIdx = table.columns.indexOf("RouteId");
      const methodIdx = table.columns.indexOf("Method");
      const pathIdx = table.columns.indexOf("Path");
      const handlerIdx = table.columns.indexOf("Handler");
      const fileIdx = table.columns.indexOf("File");
      const purposeIdx = table.columns.indexOf("Purpose");
      for (const row of table.rows) {
        const method = row[methodIdx >= 0 ? methodIdx : 0] ?? "-";
        const routePath = row[pathIdx >= 0 ? pathIdx : 1] ?? "/";
        if (method === "-") continue;

        const file = fileIdx >= 0 ? (row[fileIdx] ?? "") : "";
        const id =
          routeIdIdx >= 0 && row[routeIdIdx]
            ? row[routeIdIdx]
            : `${file}#${method}:${routePath}`;
        const handler = handlerIdx >= 0 ? (row[handlerIdx] ?? "-") : "-";
        const purpose = purposeIdx >= 0 ? (row[purposeIdx] ?? "-") : "-";
        const routeLabel = `${method} ${routePath}`;

        entityMeta.set(id, {
          type: "node_routes",
          purpose,
          file,
          extra: `Path: ${routePath} | Handler: ${handler}`,
        });
        entityLabels.set(id, routeLabel);

        // A route belongs to its source module even when the relationship
        // scanner only knows about imports such as app -> auth.routes.
        const moduleName = file ? path.basename(file, path.extname(file)) : "";
        if (moduleName) {
          nodeIds.add(moduleName);
          if (
            !edges.some(
              (edge) =>
                edge.from === moduleName &&
                edge.to === id &&
                edge.relation === "declares",
            )
          ) {
            edges.push({ from: moduleName, to: id, relation: "declares" });
          }
        }
      }
      continue;
    }

    if (table.name === "biocore_profiles") continue;

    const architectureTable = ARCHITECTURE_COMPONENT_TABLES.has(table.name);
    const nameIdx = Math.max(table.columns.indexOf("Name"), 0);
    const fileIdx = table.columns.indexOf("File");
    const purposeIdx = table.columns.indexOf("Purpose");
    const layerIdx = table.columns.indexOf("Layer");
    const kindIdx = table.columns.indexOf("Kind");
    const parentIdx = table.columns.indexOf("Parent");
    const skipCols = new Set(["Name", "File", "Purpose"]);

    for (const row of table.rows) {
      const name = row[nameIdx] ?? "";
      if (!name || name === "-") continue;
      if (
        architectureTable &&
        !shouldShowArchitectureComponent(
          table.name,
          name,
          row,
          layerIdx,
          kindIdx,
        )
      ) {
        continue;
      }

      const file = fileIdx >= 0 ? (row[fileIdx] ?? "") : "";
      const id = architectureTable && file ? `${file}#${name}` : name;
      const extra = table.columns
        .map((col, i) =>
          !skipCols.has(col) && row[i] && row[i] !== "-"
            ? `${col}: ${row[i]}`
            : null,
        )
        .filter(Boolean)
        .join(" | ");

      entityMeta.set(id, {
        type: architectureTable
          ? architectureNodeType(
              table.name,
              layerIdx >= 0 ? (row[layerIdx] ?? "") : "",
            )
          : table.name,
        purpose: purposeIdx >= 0 ? (row[purposeIdx] ?? "-") : "-",
        file,
        extra,
      });
      entityLabels.set(id, name);

      if (architectureTable && file) {
        const moduleName = path.basename(file, path.extname(file));
        nodeIds.add(moduleName);
        addGraphEdge(edges, {
          from: moduleName,
          to: id,
          relation: "declares",
        });
      }

      if (table.name === "biocore_cells" && parentIdx >= 0) {
        const parent = row[parentIdx] ?? "-";
        if (parent !== "-") {
          nodeIds.add(name);
          nodeIds.add(parent);
          addGraphEdge(edges, {
            from: name,
            to: parent,
            relation: "inherits-cell-tools",
          });
        }
      }
    }
  }

  // Phase 2: build edges and collect all node IDs from relationships table
  const relTable = tables.find((t) => t.name === "relationships");

  if (relTable) {
    const fi = relTable.columns.indexOf("From");
    const ti = relTable.columns.indexOf("To");
    const ri = relTable.columns.indexOf("Relation");
    for (const row of relTable.rows) {
      const from = row[fi >= 0 ? fi : 0];
      const to = row[ti >= 0 ? ti : 1];
      if (!from || !to || from === "-" || to === "-") continue;

      // Extract confidence if available (from semantic_relationships table)
      const ci = relTable.columns.indexOf("Confidence");
      const confidence = ci >= 0 && row[ci] ? parseFloat(row[ci]) : undefined;

      nodeIds.add(from);
      nodeIds.add(to);
      edges.push({
        from,
        to,
        relation: ri >= 0 ? (row[ri] ?? "imports") : "imports",
        confidence,
      });
    }
  }

  // Phase 3: also surface entity nodes that have no relationships yet
  for (const id of entityMeta.keys()) nodeIds.add(id);

  // Phase 4: create node objects — use entity metadata where available, infer type otherwise
  for (const id of nodeIds) {
    const meta = entityMeta.get(id);
    nodes.push(
      meta
        ? { id, label: entityLabels.get(id) ?? id, ...meta }
        : {
            id,
            label: id,
            type: inferNodeType(id),
            purpose: "-",
            file: "",
            extra: "",
          },
    );
  }

  const resolvedProject = contextIndex.meta.get("project") ?? project;

  return { nodes, edges, project: resolvedProject };
}

function shouldShowArchitectureComponent(
  tableName: string,
  name: string,
  row: string[],
  layerIdx: number,
  kindIdx: number,
): boolean {
  if (layerIdx < 0 || kindIdx < 0) return false;
  const layer = row[layerIdx] ?? "";
  const kind = row[kindIdx] ?? "";

  if (tableName === "biocore_components") {
    if (layer === "Molecule") return kind === "class" && /Molecule$/.test(name);
    return kind === "class" && HIGH_LEVEL_BIOCORE_LAYERS.has(layer);
  }

  if (layer === "Molecule") return kind === "class" && /Molecule$/.test(name);
  if (layer === "Domain") {
    return (
      kind === "interface" ||
      (kind === "class" && /(?:Error|Provider|Port)$/.test(name))
    );
  }
  if (layer === "Infrastructure") {
    return (
      kind === "class" &&
      /(?:Service|Repository|Provider|Storage|Worker|Scheduler|Factory|Coordinator|Client|Database|Logger|Adapter)$/.test(
        name,
      )
    );
  }
  if (layer === "Composition") {
    return (
      kind === "interface" &&
      /(?:Container|Runtime|Options|Application)$/.test(name)
    );
  }

  return false;
}

function architectureNodeType(tableName: string, layer: string): string {
  if (layer === "Molecule") return "node_molecule";
  if (layer === "Infrastructure" || layer === "Composition")
    return "infrastructure";
  if (layer === "Domain") return "biocore_domain";
  if (tableName === "biocore_components") {
    return `biocore_${layer.toLowerCase()}`;
  }
  return tableName;
}

function addGraphEdge(edges: GraphEdge[], edge: GraphEdge): void {
  if (
    !edges.some(
      (existing) =>
        existing.from === edge.from &&
        existing.to === edge.to &&
        existing.relation === edge.relation,
    )
  ) {
    edges.push(edge);
  }
}

function inferNodeType(name: string): string {
  if (/^use[A-Z]/.test(name)) return "react_hooks";
  if (/Provider$|Context$/.test(name)) return "react_components";
  if (/Component$/.test(name)) return "react_components";
  if (/\.routes?$|\.router$/.test(name)) return "node_routes";
  if (/Cortex$/.test(name)) return "biocore_cortex";
  if (/Orchestrator$/.test(name)) return "biocore_orchestrator";
  if (/Organism$/.test(name)) return "biocore_organism";
  if (/Cell(Server)?$/.test(name)) return "biocore_cell";
  if (/Atom$/.test(name)) return "biocore_atom";
  if (/Molecule$/.test(name)) return "node_molecule";
  if (/Service$|Repository$|Provider$/.test(name)) return "node_service";
  if (/\.middleware$|Middleware$|Guard$/.test(name)) return "node_middleware";
  if (/^(logger|database|scheduler|cache|config|server|app|index)$/.test(name))
    return "infrastructure";
  return "module";
}

function parseToon(
  content: string,
): { name: string; columns: string[]; rows: string[][] }[] {
  const tables: { name: string; columns: string[]; rows: string[][] }[] = [];
  let current: (typeof tables)[0] | null = null;

  for (const raw of content.split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;

    if (line.startsWith("--- ")) {
      current = { name: line.slice(4).trim(), columns: [], rows: [] };
      tables.push(current);
    } else if (current && current.columns.length === 0) {
      current.columns = line.split(" | ").map((c) => c.trim());
    } else if (current) {
      current.rows.push(line.split(" | ").map((c) => c.trim()));
    }
  }

  return tables;
}

function getNonce(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from(
    { length: 32 },
    () => chars[Math.floor(Math.random() * chars.length)],
  ).join("");
}
