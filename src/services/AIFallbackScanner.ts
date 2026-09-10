import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";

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

export interface AIFallbackResult {
  toonContent: string;
  errors: string[];
}

export class AIFallbackScanner {
  async scan(
    rootDir: string,
    scanDirs: string[],
    models: readonly vscode.LanguageModelChat[],
  ): Promise<AIFallbackResult> {
    const errors: string[] = [];
    const project = path.basename(rootDir);

    const fileTree = buildFileTree(rootDir, scanDirs);
    const fileContents = sampleKeyFiles(rootDir, scanDirs);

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
      errors.push(`AI fallback scanner: ${(err as Error).message}`);
      return { toonContent: "", errors };
    }

    const toonMatch =
      raw.match(/```(?:toon)?\n([\s\S]+?)```/) ??
      raw.match(/(---\s+\w[\s\S]+)/);

    if (!toonMatch) {
      errors.push("AI fallback: could not extract TOON block from response.");
      return { toonContent: "", errors };
    }

    return { toonContent: toonMatch[1].trim(), errors };
  }
}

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
  // Collect all source files
  const allFiles: string[] = [];
  for (const dir of scanDirs) {
    const absDir = path.resolve(rootDir, dir);
    if (fs.existsSync(absDir)) collectSourceFiles(absDir, allFiles);
  }

  // Sort: key-named files first, then by directory depth (shallower = more important)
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
