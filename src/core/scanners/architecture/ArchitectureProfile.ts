import * as fs from "node:fs";
import * as path from "node:path";
import { discoverPackageJsonPaths } from "../../ProjectDiscovery";
import { collectFiles } from "../react/ReactComponentScanner";

export type ArchitectureProfileId =
  | "generic"
  | "biocore"
  | "biocore-application";

export interface ArchitectureDetection {
  profile: ArchitectureProfileId;
  confidence: number;
  evidence: string[];
}

/**
 * Detects architectural conventions without relying on a repository name.
 * Explicit configuration always wins; auto mode requires multiple signals so
 * a project that merely uses Express or a folder called `molecules` is not
 * classified as BioCore.
 */
export function detectArchitectureProfile(
  rootDir: string,
  scanDirectories: string[],
  requested: string = "auto",
): ArchitectureDetection {
  if (requested === "biocore" || requested === "biocore-application") {
    return {
      profile: requested,
      confidence: 1,
      evidence: [`explicit:${requested}`],
    };
  }

  if (requested === "generic") {
    return { profile: "generic", confidence: 1, evidence: ["explicit:generic"] };
  }

  const files = collectSourceFiles(rootDir, scanDirectories);
  const normalizedFiles = files.map((file) => file.toLowerCase());
  const manifests = readManifests(rootDir);
  const dependencyText = manifests.join("\n").toLowerCase();

  const biocoreEvidence: string[] = [];
  addEvidence(
    biocoreEvidence,
    normalizedFiles,
    /(?:^|\/)unifiedcortex\.(ts|tsx|js|jsx)$/,
    "UnifiedCortex",
  );
  addEvidence(
    biocoreEvidence,
    normalizedFiles,
    /(?:^|\/)baseorchestrator\.(ts|tsx|js|jsx)$/,
    "BaseOrchestrator",
  );
  addEvidence(
    biocoreEvidence,
    normalizedFiles,
    /(?:^|\/)baseorganisms\.(ts|tsx|js|jsx)$/,
    "BaseOrganisms",
  );
  addEvidence(
    biocoreEvidence,
    normalizedFiles,
    /(?:^|\/)cellserver\.(ts|tsx|js|jsx)$/,
    "CellServer",
  );
  addEvidence(
    biocoreEvidence,
    normalizedFiles,
    /(?:^|\/)routeregistry\.(ts|tsx|js|jsx)$/,
    "RouteRegistry",
  );
  addEvidence(
    biocoreEvidence,
    normalizedFiles,
    /(?:^|\/)config\/registry\.json$/,
    "registry.json",
  );
  if (dependencyText.includes("@modelcontextprotocol/sdk")) {
    biocoreEvidence.push("MCP SDK dependency");
  }

  const applicationEvidence: string[] = [];
  addEvidence(
    applicationEvidence,
    normalizedFiles,
    /(?:^|\/)src\/routes\/[^/]+\.(ts|tsx|js|jsx)$/,
    "src/routes",
  );
  addEvidence(
    applicationEvidence,
    normalizedFiles,
    /(?:^|\/)src\/molecules\/imolecule\.(ts|tsx|js|jsx)$/,
    "IMolecule contract",
  );
  addEvidence(
    applicationEvidence,
    normalizedFiles,
    /(?:^|\/)src\/domains\//,
    "src/domains",
  );
  addEvidence(
    applicationEvidence,
    normalizedFiles,
    /(?:^|\/)src\/infrastructure\//,
    "src/infrastructure",
  );
  addEvidence(
    applicationEvidence,
    normalizedFiles,
    /(?:^|\/)frontend\/src\//,
    "frontend/src",
  );
  if (dependencyText.includes('"express"')) {
    applicationEvidence.push("Express dependency");
  }

  if (biocoreEvidence.length >= 2) {
    return {
      profile: "biocore",
      confidence: Math.min(1, 0.55 + biocoreEvidence.length * 0.08),
      evidence: biocoreEvidence,
    };
  }

  if (applicationEvidence.length >= 3) {
    return {
      profile: "biocore-application",
      confidence: Math.min(1, 0.5 + applicationEvidence.length * 0.08),
      evidence: applicationEvidence,
    };
  }

  return {
    profile: "generic",
    confidence: 0.25,
    evidence: [...biocoreEvidence, ...applicationEvidence],
  };
}

function collectSourceFiles(rootDir: string, scanDirectories: string[]): string[] {
  const files: string[] = [];
  const errors: string[] = [];

  for (const directory of scanDirectories) {
    files.push(
      ...collectFiles(
        path.resolve(rootDir, directory),
        [".ts", ".tsx", ".js", ".jsx", ".json"],
        errors,
      ),
    );
  }

  return files.map((file) => path.relative(rootDir, file).replace(/\\/g, "/"));
}

function readManifests(rootDir: string): string[] {
  const contents: string[] = [];

  for (const manifest of discoverPackageJsonPaths(rootDir)) {
    try {
      contents.push(fs.readFileSync(manifest, "utf-8"));
    } catch {
      // The scanner remains usable when one nested package is unreadable.
    }
  }

  return contents;
}

function addEvidence(
  evidence: string[],
  files: string[],
  pattern: RegExp,
  label: string,
): void {
  if (files.some((file) => pattern.test(file))) evidence.push(label);
}
