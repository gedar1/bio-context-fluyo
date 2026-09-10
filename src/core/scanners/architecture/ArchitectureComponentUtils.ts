import * as fs from "node:fs";
import * as path from "node:path";
import { collectFiles } from "../react/ReactComponentScanner";

export type ArchitectureComponentMode = "biocore" | "biocore-application";

const DECLARATION =
  /(?:export\s+(?:default\s+)?)?(?:abstract\s+)?(class|interface|type|function)\s+([A-Za-z_$][\w$]*)/g;
const EXPORTED_CONST =
  /export\s+(?:async\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/g;

export function scanArchitectureComponents(
  rootDir: string,
  scanDirectories: string[],
  mode: ArchitectureComponentMode,
): { rows: string[][]; errors: string[] } {
  const errors: string[] = [];
  const rows: string[][] = [];
  const seen = new Set<string>();

  for (const directory of scanDirectories) {
    const files = collectFiles(
      path.resolve(rootDir, directory),
      [".ts", ".tsx", ".js", ".jsx"],
      errors,
    );

    for (const filePath of files) {
      try {
        const content = fs.readFileSync(filePath, "utf-8");
        const file = path.relative(rootDir, filePath).replace(/\\/g, "/");
        const layer = classifyLayer(file, content, mode);
        if (!layer) continue;

        const declarations = extractDeclarations(content, path.basename(file));
        for (const declaration of declarations) {
          const key = `${declaration.name}|${file}`;
          if (seen.has(key)) continue;
          seen.add(key);

          rows.push([
            declaration.name,
            layer,
            declaration.kind,
            file,
            extractContract(content),
            "-",
          ]);
        }
      } catch (err) {
        errors.push(`${filePath}: ${(err as Error).message}`);
      }
    }
  }

  return { rows, errors };
}

function classifyLayer(
  file: string,
  content: string,
  mode: ArchitectureComponentMode,
): string | null {
  const normalized = `/${file.toLowerCase()}/`;
  const base = path.basename(file).toLowerCase();

  if (mode === "biocore") {
    if (base === "unifiedcortex.ts" || base === "unifiedcortex.js")
      return "Cortex";
    if (base === "baseorchestrator.ts" || base === "baseorchestrator.js")
      return "Orchestrator";
    if (base === "baseorganisms.ts" || base === "baseorganisms.js")
      return "Organism";
    if (base === "cellserver.ts" || base === "cellserver.js") return "Cell";
    if (base === "routeregistry.ts" || base === "routeregistry.js")
      return "Server";
    if (normalized.includes("/cells/")) return "Cell";
    if (normalized.includes("/organisms/")) return "Organism";
    if (normalized.includes("/molecules/")) return "Molecule";
    if (normalized.includes("/atoms/")) return "Atom";
    if (normalized.includes("/strategies/")) return "Strategy";
    if (normalized.includes("/infrastructure/")) return "Infrastructure";
    if (normalized.includes("/server/")) return "Server";
    return null;
  }

  if (normalized.includes("/routes/")) return "Route";
  if (normalized.includes("/molecules/")) return "Molecule";
  if (normalized.includes("/atoms/")) return "Atom";
  if (normalized.includes("/domains/")) return "Domain";
  if (normalized.includes("/infrastructure/")) return "Infrastructure";
  if (normalized.includes("/middleware/")) return "Middleware";
  if (normalized.includes("/schemas/")) return "Schema";
  if (normalized.includes("/frontend/src/hooks/")) return "FrontendHook";
  if (normalized.includes("/frontend/src/components/"))
    return "FrontendComponent";
  if (normalized.includes("/frontend/src/pages/")) return "FrontendPage";
  if (normalized.includes("/frontend/src/context/")) return "FrontendContext";
  if (normalized.includes("/frontend/src/services/")) return "FrontendService";

  if (
    /(?:^|\/)(?:app|index)\.(ts|tsx|js|jsx)$/.test(file.toLowerCase()) &&
    /express|createApp|MoleculeContainer/.test(content)
  ) {
    return "Composition";
  }

  return null;
}

function extractDeclarations(
  content: string,
  fileName: string,
): { name: string; kind: string }[] {
  const declarations: { name: string; kind: string }[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;

  DECLARATION.lastIndex = 0;
  while ((match = DECLARATION.exec(content))) {
    const kind = match[1];
    const name = match[2];
    if (!seen.has(name)) {
      seen.add(name);
      declarations.push({ name, kind });
    }
  }

  EXPORTED_CONST.lastIndex = 0;
  while ((match = EXPORTED_CONST.exec(content))) {
    const name = match[1];
    if (!seen.has(name)) {
      seen.add(name);
      declarations.push({ name, kind: "const" });
    }
  }

  if (declarations.length === 0) {
    declarations.push({
      name: fileName.replace(/\.(ts|tsx|js|jsx)$/i, ""),
      kind: "module",
    });
  }

  return declarations;
}

function extractContract(content: string): string {
  const contracts = new Set<string>();
  const implementsPattern = /\bimplements\s+([A-Za-z_$][\w$]*)/g;
  const extendsPattern = /\bextends\s+([A-Za-z_$][\w$]*)/g;
  let match: RegExpExecArray | null;

  while ((match = implementsPattern.exec(content))) contracts.add(match[1]);
  while ((match = extendsPattern.exec(content))) contracts.add(`extends ${match[1]}`);

  return contracts.size ? [...contracts].join(",") : "-";
}
