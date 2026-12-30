import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import { choice, noul, score } from "@typesafe-ai/sdk";
import { getTypeSafeClient } from "./TypeSafeClient";

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".git",
  "coverage",
  "__pycache__",
]);
const KEY_NAMES =
  /^(index|main|app|server|handler|router|routes?|service|middleware|controller|lambda|function)/i;
const SOURCE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".py", ".java", ".go"];
const MAX_FILE_CHARS = 80; // lines per file
const MAX_TOTAL_CHARS = 5000; // total content budget

export interface TypeSafeFallbackResult {
  toonContent: string;
  errors: string[];
  source: "typesafe" | "llm-fallback";
}

export interface ProjectClassification {
  projectType: string;
  mainFramework: string;
  isServerless: boolean;
  usesCleanArchitecture: boolean;
  hasDependencyInjection: boolean;
  hasTests: boolean;
  complexityLevel: number;
  confidence: number;
}

/**
 * TypeSafeFallbackScanner uses TypeSafe Jev for fast, structured project classification.
 * Falls back to traditional LLM when TypeSafe is unavailable or confidence is low.
 *
 * Benefits over traditional LLM:
 * - 10-20x faster (70-500ms vs 5-10s)
 * - 10-15x cheaper ($0.042/million vs $0.50-2/million)
 * - Structured output (no parsing needed)
 * - Confidence scores for reliability
 */
export class TypeSafeFallbackScanner {
  async scan(
    rootDir: string,
    scanDirs: string[],
    models: readonly vscode.LanguageModelChat[],
  ): Promise<TypeSafeFallbackResult> {
    const errors: string[] = [];
    const project = path.basename(rootDir);

    // Build file tree and sample key files
    const fileTree = buildFileTree(rootDir, scanDirs);
    const fileContents = sampleKeyFiles(rootDir, scanDirs);

    // Try TypeSafe classification first
    const client = getTypeSafeClient();

    if (client.isReady()) {
      try {
        const classification = await this.classifyProject(
          project,
          fileTree,
          fileContents,
          errors,
        );

        if (classification && classification.confidence >= 0.7) {
          // Generate TOON from structured classification
          const toonContent = this.generateToonFromClassification(
            project,
            classification,
            fileTree,
            fileContents,
          );
          return { toonContent, errors, source: "typesafe" };
        }
      } catch (err) {
        errors.push(
          `TypeSafe classification failed: ${(err as Error).message}`,
        );
      }
    }

    // Fall back to traditional LLM
    if (models.length > 0) {
      const result = await this.llmFallback(
        project,
        fileTree,
        fileContents,
        models,
        errors,
      );
      return { ...result, source: "llm-fallback" };
    }

    errors.push("No classification method available (TypeSafe or LLM)");
    return { toonContent: "", errors, source: "llm-fallback" };
  }

  /**
   * Classify project using TypeSafe Jev in a single parallel request.
   * Sends 6 questions at once (latency: 70-500ms total).
   */
  private async classifyProject(
    project: string,
    fileTree: string,
    fileContents: string,
    errors: string[],
  ): Promise<ProjectClassification | null> {
    const client = getTypeSafeClient();
    if (!client.isReady()) return null;

    try {
      const sdkClient = client.getSDKClient();
      if (!sdkClient) return null;

      const response = await sdkClient.systemOne({
        state: {
          project_name: project,
          file_tree: fileTree,
          file_contents: fileContents,
        },
        questions: {
          projectType: choice("What type of project is this?", {
            "api-rest": "REST API backend service",
            "api-graphql": "GraphQL API backend",
            lambda: "Serverless lambda functions",
            cli: "Command-line interface tool",
            frontend: "Frontend web application",
            library: "Reusable library or package",
            "backend-service": "General backend service",
            fullstack: "Full-stack application (frontend + backend)",
          }),
          mainFramework: choice("What is the primary framework or stack?", {
            react: "React (Create React App, Vite, etc.)",
            nextjs: "Next.js",
            angular: "Angular",
            vue: "Vue.js",
            "node-express": "Node.js with Express",
            nestjs: "NestJS",
            fastify: "Fastify",
            serverless: "Serverless Framework / AWS Lambda",
            generic: "No specific framework",
          }),
          isServerless: noul(
            "Does this project use serverless architecture (AWS Lambda, Azure Functions, etc.)?",
          ),
          usesCleanArch: noul(
            "Does this project follow clean architecture or hexagonal architecture patterns?",
          ),
          hasDependencyInjection: noul(
            "Does this project use dependency injection (DI container, Inversify, etc.)?",
          ),
          hasTests: noul("Does this project have test files?"),
          complexityLevel: score("How complex is this project architecture?", [
            "Simple (single file or few modules)",
            "Basic (organized into folders)",
            "Moderate (multiple layers)",
            "Complex (microservices or modular architecture)",
            "Enterprise (distributed systems, multiple services)",
          ]),
        },
      });

      const answers = response.answers;

      return {
        projectType: answers.projectType.choice,
        mainFramework: answers.mainFramework.choice,
        isServerless: answers.isServerless.noul > 0.5,
        usesCleanArchitecture: answers.usesCleanArch.noul > 0.5,
        hasDependencyInjection: answers.hasDependencyInjection.noul > 0.5,
        hasTests: answers.hasTests.noul > 0.5,
        complexityLevel: answers.complexityLevel.score,
        confidence: Math.min(
          answers.projectType.confidence ?? 0.5,
          answers.mainFramework.confidence ?? 0.5,
        ),
      };
    } catch (err) {
      errors.push(`TypeSafe API error: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Generate TOON content from structured classification.
   * No parsing needed - all data is already typed.
   */
  private generateToonFromClassification(
    project: string,
    classification: ProjectClassification,
    fileTree: string,
    _fileContents: string,
  ): string {
    // Extract entities from file tree based on classification
    const entities = this.extractEntities(fileTree, classification);

    const lines: string[] = [];
    lines.push("--- meta");
    lines.push("Key | Value");
    lines.push(`Project | ${project}`);
    lines.push(`Type | ${classification.projectType}`);
    lines.push(`Framework | ${classification.mainFramework}`);
    lines.push(`Serverless | ${classification.isServerless}`);
    lines.push(`CleanArch | ${classification.usesCleanArchitecture}`);
    lines.push(`DI | ${classification.hasDependencyInjection}`);
    lines.push(`Tests | ${classification.hasTests}`);
    lines.push(`Complexity | ${classification.complexityLevel}`);
    lines.push(`Confidence | ${classification.confidence.toFixed(2)}`);
    lines.push("");

    if (entities.length > 0) {
      lines.push("--- entities");
      lines.push("Name | Type | File | Purpose");
      for (const entity of entities) {
        lines.push(
          `${entity.name} | ${entity.type} | ${entity.file} | ${entity.purpose}`,
        );
      }
      lines.push("");
    }

    return lines.join("\n");
  }

  /**
   * Extract entities from file tree based on project classification.
   */
  private extractEntities(
    fileTree: string,
    classification: ProjectClassification,
  ): Array<{ name: string; type: string; file: string; purpose: string }> {
    const entities: Array<{
      name: string;
      type: string;
      file: string;
      purpose: string;
    }> = [];
    const lines = fileTree.split("\n");

    for (const line of lines) {
      const match = line.match(/(\w+)\.(ts|tsx|js|jsx|py|java|go)$/);
      if (!match) continue;

      const fileName = match[1];
      const ext = match[2];
      const filePath = line.trim();

      // Skip index files
      if (fileName === "index" || fileName === "main") continue;

      // Determine entity type based on file name and classification
      let entityType = "module";
      let purpose = "-";

      if (fileName.endsWith("Service")) {
        entityType = "service";
        purpose = "Business logic service";
      } else if (fileName.endsWith("Controller")) {
        entityType = "controller";
        purpose = "Request handler";
      } else if (fileName.endsWith("Repository")) {
        entityType = "repository";
        purpose = "Data access layer";
      } else if (fileName.startsWith("use") && ext.match(/tsx?$/)) {
        entityType = "hook";
        purpose = "React hook";
      } else if (fileName.match(/^[A-Z][a-z]+$/) && ext === "tsx") {
        entityType = "component";
        purpose = "React component";
      } else if (fileName.endsWith("Component") && ext.match(/tsx?$/)) {
        entityType = "component";
        purpose = "UI component";
      } else if (fileName.endsWith("Module")) {
        entityType = "module";
        purpose = "Feature module";
      } else if (fileName.endsWith("Middleware")) {
        entityType = "middleware";
        purpose = "Request middleware";
      } else if (fileName.endsWith("Util") || fileName.endsWith("Utils")) {
        entityType = "utility";
        purpose = "Utility functions";
      } else if (fileName.endsWith("Helper")) {
        entityType = "helper";
        purpose = "Helper functions";
      } else if (fileName.endsWith("Config")) {
        entityType = "config";
        purpose = "Configuration";
      } else if (fileName.endsWith("Model") || fileName.endsWith("Entity")) {
        entityType = "model";
        purpose = "Data model";
      }

      entities.push({
        name: fileName,
        type: entityType,
        file: filePath,
        purpose,
      });
    }

    // Limit to top 20 entities to keep output compact
    return entities.slice(0, 20);
  }

  /**
   * Fall back to traditional LLM (Copilot) classification.
   */
  private async llmFallback(
    project: string,
    fileTree: string,
    fileContents: string,
    models: readonly vscode.LanguageModelChat[],
    errors: string[],
  ): Promise<{ toonContent: string; errors: string[] }> {
    const prompt = buildPrompt(project, fileTree, fileContents);

    let raw = "";
    try {
      const messages = [
        vscode.LanguageModelChatMessage.Assistant(
          "You are a code analyzer. You output ONLY valid TOON format. No explanations. No questions. No commentary.",
        ),
        vscode.LanguageModelChatMessage.User(prompt),
      ];
      const req = await models[0].sendRequest(messages, {});
      for await (const chunk of req.stream) {
        if (chunk instanceof vscode.LanguageModelTextPart) raw += chunk.value;
      }
    } catch (err) {
      errors.push(`LLM fallback scanner: ${(err as Error).message}`);
      return { toonContent: "", errors };
    }

    const toonMatch =
      raw.match(/```(?:toon)?\n([\s\S]+?)```/) ??
      raw.match(/(---\s+\w[\s\S]+)/);

    if (!toonMatch) {
      errors.push("LLM fallback: could not extract TOON block from response.");
      return { toonContent: "", errors };
    }

    return { toonContent: toonMatch[1].trim(), errors };
  }
}

// Helper functions (same as original AIFallbackScanner)

function buildPrompt(
  project: string,
  fileTree: string,
  fileContents: string,
): string {
  return `Analyze this project and generate TOON context tables with enriched Purpose values.

Project: ${project}

FILE STRUCTURE:
${fileTree}

KEY FILE CONTENTS:
${fileContents}

INSTRUCTIONS — follow exactly:
1. Identify what kind of project this is (lambda, middleware, API, CLI, etc.)
2. Create appropriate entity tables (handlers, services, middleware, models, resolvers, etc.)
3. Every entity row MUST have a Purpose value — 1 sentence, business-focused, max 80 chars
4. Include a relationships table showing imports between files
5. Skip pure config files, test files, and type-only files

TOON FORMAT — return this exact structure:
\`\`\`toon
--- <entity_table_name>
Name | File | Purpose | <other_relevant_cols>
<name> | <file> | <purpose> | <value>

--- relationships
From | To | Relation | File
<from> | <to> | imports|uses|injects | <file>
\`\`\`

CRITICAL: Return ONLY the \`\`\`toon block. No explanation before or after. No questions.`;
}

function buildFileTree(rootDir: string, scanDirs: string[]): string {
  const lines: string[] = [];

  for (const dir of scanDirs) {
    const absDir = path.resolve(rootDir, dir);
    if (!fs.existsSync(absDir)) continue;
    walkTree(absDir, rootDir, lines, 0, 3);
  }

  return lines.slice(0, 60).join("\n");
}

function walkTree(
  dir: string,
  rootDir: string,
  lines: string[],
  depth: number,
  maxDepth: number,
): void {
  if (depth > maxDepth) return;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  const indent = "  ".repeat(depth);
  const rel = path.relative(rootDir, dir).replace(/\\/g, "/");

  if (depth === 0) lines.push(rel + "/");

  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    if (e.isDirectory()) {
      lines.push(`${indent}  ${e.name}/`);
      walkTree(path.join(dir, e.name), rootDir, lines, depth + 1, maxDepth);
    } else if (SOURCE_EXTS.some((ext) => e.name.endsWith(ext))) {
      lines.push(`${indent}  ${e.name}`);
    }
  }
}

function sampleKeyFiles(rootDir: string, scanDirs: string[]): string {
  const allFiles: string[] = [];
  for (const dir of scanDirs) {
    const absDir = path.resolve(rootDir, dir);
    if (fs.existsSync(absDir)) collectSourceFiles(absDir, allFiles);
  }

  allFiles.sort((a, b) => {
    const aKey = KEY_NAMES.test(path.basename(a, path.extname(a))) ? 0 : 1;
    const bKey = KEY_NAMES.test(path.basename(b, path.extname(b))) ? 0 : 1;
    if (aKey !== bKey) return aKey - bKey;
    return a.split(path.sep).length - b.split(path.sep).length;
  });

  const parts: string[] = [];
  let totalChars = 0;

  for (const filePath of allFiles) {
    if (totalChars >= MAX_TOTAL_CHARS) break;

    try {
      const lines = fs.readFileSync(filePath, "utf-8").split("\n");
      const snippet = lines.slice(0, MAX_FILE_CHARS).join("\n");
      const rel = path.relative(rootDir, filePath).replace(/\\/g, "/");
      const block = `\n// ${rel}\n${snippet}`;
      parts.push(block);
      totalChars += block.length;
    } catch {
      /* skip unreadable files */
    }
  }

  return parts.join("\n---\n");
}

function collectSourceFiles(dir: string, results: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      collectSourceFiles(full, results);
    } else if (SOURCE_EXTS.some((ext) => e.name.endsWith(ext))) {
      results.push(full);
    }
  }
}
