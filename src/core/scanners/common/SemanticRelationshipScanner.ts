import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "../react/ReactComponentScanner";
import {
  getTypeSafeClient,
  SemanticRelation,
  RelationshipClassification,
} from "../../../services/TypeSafeClient";

/**
 * Captures relative imports with more context for semantic analysis.
 * Groups: namespace import, named imports, default import, module path
 */
const IMPORT_LINE =
  /import\s+(?:(?:\*\s+as\s+(\w+))|(?:\{([^}]+)\})|(\w+))(?:\s*,\s*(?:\{([^}]+)\}|(\w+)))?\s+from\s+['"](\.[^'"]+)['"]/g;

/**
 * Maximum lines of context to extract around an import for semantic analysis.
 * Increased from 5 to 15 to capture more usage patterns.
 */
const CONTEXT_LINES = 15;

/**
 * Minimum confidence threshold for using TypeSafe classification.
 * Below this, fall back to heuristic-based classification.
 */
const CONFIDENCE_THRESHOLD = 0.7;

/**
 * Maximum relationships to classify in a single TypeSafe API batch call.
 */
const BATCH_SIZE = 20;

/**
 * SemanticRelationshipScanner uses TypeSafe Jev to classify code relationships
 * beyond simple import detection. It can identify:
 * - uses: Hook or utility usage
 * - injects: Dependency injection
 * - extends: Class inheritance
 * - implements: Interface implementation
 * - calls: Direct function calls
 * - configures: Configuration relationships
 * - renders: Component rendering (React/Angular)
 *
 * Falls back to heuristics when TypeSafe is unavailable or confidence is low.
 */
export class SemanticRelationshipScanner implements Scanner {
  readonly facetName = "semantic_relationships";
  private readonly useSemantic: boolean;

  constructor(options?: { useSemantic?: boolean }) {
    this.useSemantic = options?.useSemantic ?? true;
  }

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];

    // Build a map of all internal files for filtering
    const allFiles = new Map<string, string>(); // basename → relative path
    for (const dir of scanDirectories) {
      const absDir = path.resolve(rootDir, dir);
      const files = collectFiles(
        absDir,
        [".ts", ".tsx", ".js", ".jsx"],
        errors,
      );
      for (const f of files) {
        const rel = path.relative(rootDir, f).replace(/\\/g, "/");
        const base = path.basename(f, path.extname(f));
        allFiles.set(base.toLowerCase(), rel);
      }
    }

    // Collect all relationships with context
    const relationships = new Map<string, RelationshipCandidate>();

    for (const dir of scanDirectories) {
      const absDir = path.resolve(rootDir, dir);
      const files = collectFiles(
        absDir,
        [".ts", ".tsx", ".js", ".jsx"],
        errors,
      );

      for (const filePath of files) {
        try {
          const content = fs.readFileSync(filePath, "utf-8");
          const rel = path.relative(rootDir, filePath).replace(/\\/g, "/");
          const fromName = path.basename(filePath, path.extname(filePath));

          const candidates = extractRelationships(
            content,
            fromName,
            rel,
            rootDir,
            filePath,
            allFiles,
          );

          for (const candidate of candidates) {
            const key = `${candidate.from}→${candidate.to}`;
            if (!relationships.has(key)) {
              relationships.set(key, candidate);
            }
          }
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    // Classify relationships using TypeSafe or heuristics
    const rows: string[][] = [];

    if (this.useSemantic && relationships.size > 0) {
      const classified = await this.classifyRelationships(
        Array.from(relationships.values()),
        errors,
      );
      for (const rel of classified) {
        rows.push([
          rel.from,
          rel.to,
          rel.relation,
          rel.confidence.toFixed(2),
          rel.file,
        ]);
      }
    } else {
      // Fallback to heuristics only
      for (const candidate of relationships.values()) {
        const relation = this.heuristicRelation(candidate.symbols);
        rows.push([
          candidate.from,
          candidate.to,
          relation,
          "0.50",
          candidate.file,
        ]);
      }
    }

    return {
      table: new TableStructure(
        "semantic_relationships",
        ["From", "To", "Relation", "Confidence", "File"],
        rows,
      ),
      errors,
    };
  }

  /**
   * Classify relationships using TypeSafe Jev with confidence-gated fallback.
   */
  private async classifyRelationships(
    candidates: RelationshipCandidate[],
    errors: string[],
  ): Promise<
    Array<
      RelationshipCandidate & { relation: SemanticRelation; confidence: number }
    >
  > {
    const client = getTypeSafeClient();
    const results: Array<
      RelationshipCandidate & { relation: SemanticRelation; confidence: number }
    > = [];

    if (!client.isReady()) {
      errors.push(client.getLastError() || "TypeSafe client not ready");
      // Fall back to heuristics for all
      return candidates.map((c) => ({
        ...c,
        relation: this.heuristicRelation(c.symbols),
        confidence: 0.5,
      }));
    }

    // Process in batches
    for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
      const batch = candidates.slice(i, i + BATCH_SIZE);

      try {
        const classifications = await client.classifyRelationshipsBatch(
          batch.map((c, idx) => ({
            id: `${i + idx}`,
            fromFile: c.from,
            toFile: c.to,
            importedSymbols: c.symbols,
            codeSnippet: c.codeSnippet,
            usageContext: c.usageContext,
          })),
        );

        for (let j = 0; j < batch.length; j++) {
          const candidate = batch[j];
          const classification = classifications.get(`${i + j}`);

          if (
            classification &&
            classification.confidence >= CONFIDENCE_THRESHOLD
          ) {
            results.push({
              ...candidate,
              relation: classification.relation,
              confidence: classification.confidence,
            });
          } else {
            // Low confidence or no result: fall back to heuristic
            const heuristic = this.heuristicRelation(candidate.symbols);
            results.push({
              ...candidate,
              relation: heuristic,
              confidence: classification?.confidence ?? 0.5,
            });
          }
        }
      } catch (err) {
        errors.push(
          `TypeSafe classification failed: ${(err as Error).message}`,
        );
        // Fall back to heuristics for this batch
        for (const candidate of batch) {
          results.push({
            ...candidate,
            relation: this.heuristicRelation(candidate.symbols),
            confidence: 0.5,
          });
        }
      }
    }

    return results;
  }

  /**
   * Heuristic-based relationship classification (fallback).
   * This is the same logic from the original RelationshipScanner.
   */
  private heuristicRelation(symbols: string[]): SemanticRelation {
    if (symbols.some((s) => s.startsWith("use"))) return "uses";
    if (symbols.some((s) => /Service$|Repository$|Provider$/.test(s)))
      return "injects";
    if (symbols.some((s) => /Component$/.test(s))) return "renders";
    if (symbols.some((s) => /Factory$|Builder$/.test(s))) return "configures";
    return "imports";
  }
}

interface RelationshipCandidate {
  from: string;
  to: string;
  symbols: string[];
  file: string;
  codeSnippet?: string;
  usageContext?: string;
}

/**
 * Extract relationship candidates from a source file with context.
 */
function extractRelationships(
  content: string,
  fromName: string,
  fromRel: string,
  rootDir: string,
  fromAbsPath: string,
  allFiles: Map<string, string>,
): RelationshipCandidate[] {
  const rows: RelationshipCandidate[] = [];
  const lines = content.split("\n");

  IMPORT_LINE.lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = IMPORT_LINE.exec(content))) {
    const namespace = m[1];
    const named = m[2] || m[4];
    const defaultImp = m[3] || m[5];
    const modulePath = m[6];

    // Resolve the imported file path
    const resolvedDir = path.dirname(fromAbsPath);
    const resolvedBase = path.resolve(resolvedDir, modulePath);
    const toBasename = path
      .basename(resolvedBase)
      .toLowerCase()
      .replace(/\.(ts|tsx|js|jsx)$/, "");

    // Get line number for context extraction
    const matchIndex = m.index;
    let lineNumber = 0;
    let currentIndex = 0;
    for (let i = 0; i < lines.length; i++) {
      currentIndex += lines[i].length + 1;
      if (currentIndex > matchIndex) {
        lineNumber = i;
        break;
      }
    }

    // Extract code snippet around the import
    const startLine = Math.max(0, lineNumber - CONTEXT_LINES);
    const endLine = Math.min(lines.length, lineNumber + CONTEXT_LINES + 1);
    const codeSnippet = lines.slice(startLine, endLine).join("\n");

    // Extract usage patterns: find where imported symbols are actually used
    const usageContext = extractUsageContext(
      content,
      extractSymbols(namespace, defaultImp, named),
      lineNumber,
      lines,
    );

    // Direct file match
    if (allFiles.has(toBasename) && toBasename !== "index") {
      const toRel = allFiles.get(toBasename)!;
      const toName = path.basename(toRel, path.extname(toRel));
      if (fromName === toName) continue;

      const symbols = extractSymbols(namespace, defaultImp, named);
      rows.push({
        from: fromName,
        to: toName,
        symbols,
        file: fromRel,
        codeSnippet,
        usageContext,
      });
      continue;
    }

    // Barrel import (e.g. from '../hooks'): match each imported symbol against allFiles
    if (!allFiles.has(toBasename) || toBasename === "index") {
      const symbols = extractSymbols(namespace, defaultImp, named);
      for (const sym of symbols) {
        const symLower = sym.toLowerCase();
        if (allFiles.has(symLower)) {
          const toRel = allFiles.get(symLower)!;
          const toName = path.basename(toRel, path.extname(toRel));
          if (fromName === toName) continue;

          const key = `${fromName}→${toName}`;
          if (!rows.some((r) => `${r.from}→${r.to}` === key)) {
            rows.push({
              from: fromName,
              to: toName,
              symbols: [sym],
              file: fromRel,
              codeSnippet,
              usageContext,
            });
          }
        }
      }
      continue;
    }
  }

  return rows;
}

function extractSymbols(
  namespace: string | undefined,
  defaultImp: string | undefined,
  named: string | undefined,
): string[] {
  return [
    namespace,
    defaultImp,
    ...(named
      ? named.split(",").map((s) =>
          s
            .trim()
            .split(/\s+as\s+/)[0]
            .trim(),
        )
      : []),
  ].filter(Boolean) as string[];
}

/**
 * Extract usage patterns of imported symbols to provide better context to Jev.
 * This helps identify relationships like "calls", "renders", "uses", etc.
 */
function extractUsageContext(
  content: string,
  symbols: string[],
  importLineNumber: number,
  lines: string[],
): string {
  const usagePatterns: string[] = [];

  // Search for usage patterns in the file (skip the import section)
  const searchStartLine = importLineNumber + 1;
  const searchLines = lines.slice(searchStartLine, searchStartLine + 100); // Look at next 100 lines

  for (const symbol of symbols) {
    // Pattern 1: Function/method calls - symbol()
    const callPattern = new RegExp(`\\b${symbol}\\s*\\(`, "g");
    const callMatches = searchLines.filter((line) => callPattern.test(line));
    if (callMatches.length > 0) {
      usagePatterns.push(`${symbol}() is called ${callMatches.length} time(s)`);
      // Extract a sample call
      const sampleCall = callMatches[0].trim();
      if (sampleCall.length < 80) {
        usagePatterns.push(`Example: ${sampleCall}`);
      }
    }

    // Pattern 2: Method calls - something.method()
    const methodPattern = new RegExp(`\\.${symbol}\\s*\\(`, "g");
    const methodMatches = searchLines.filter((line) =>
      methodPattern.test(line),
    );
    if (methodMatches.length > 0) {
      usagePatterns.push(
        `${symbol} method is called ${methodMatches.length} time(s)`,
      );
    }

    // Pattern 3: React component rendering - <Component />
    const renderPattern = new RegExp(`<${symbol}[\\s/>]`, "g");
    const renderMatches = searchLines.filter((line) =>
      renderPattern.test(line),
    );
    if (renderMatches.length > 0) {
      usagePatterns.push(`${symbol} component is rendered`);
      const sampleRender = renderMatches[0].trim();
      if (sampleRender.length < 80) {
        usagePatterns.push(`Example: ${sampleRender}`);
      }
    }

    // Pattern 4: Hook usage - const {...} = useHook()
    if (symbol.startsWith("use")) {
      const hookPattern = new RegExp(
        `const\\s+(?:\\{[^}]+\\}|\\w+)\\s*=\\s*${symbol}\\s*\\(`,
        "g",
      );
      const hookMatches = searchLines.filter((line) => hookPattern.test(line));
      if (hookMatches.length > 0) {
        usagePatterns.push(`${symbol} hook is used`);
        const sampleHook = hookMatches[0].trim();
        if (sampleHook.length < 100) {
          usagePatterns.push(`Example: ${sampleHook}`);
        }
      }
    }

    // Pattern 5: Class instantiation - new ClassName()
    const newPattern = new RegExp(`new\\s+${symbol}\\s*\\(`, "g");
    const newMatches = searchLines.filter((line) => newPattern.test(line));
    if (newMatches.length > 0) {
      usagePatterns.push(`${symbol} is instantiated with 'new'`);
    }

    // Pattern 6: Dependency injection - constructor(private service: Service)
    const injectPattern = new RegExp(
      `(?:private|public|protected)\\s+\\w+:\\s*${symbol}`,
      "g",
    );
    const injectMatches = searchLines.filter((line) =>
      injectPattern.test(line),
    );
    if (injectMatches.length > 0) {
      usagePatterns.push(`${symbol} is injected as a dependency`);
    }

    // Pattern 7: Props passing - prop={value}
    const propsPattern = new RegExp(`\\w+\\s*=\\s*\\{?${symbol}\\}?`, "g");
    const propsMatches = searchLines.filter((line) => propsPattern.test(line));
    if (propsMatches.length > 0 && renderMatches.length > 0) {
      usagePatterns.push(`${symbol} is passed as a prop`);
    }

    // Pattern 8: Function assignment to event handlers - onClick={handleClick}
    const handlerPattern = new RegExp(`on\\w+\\s*=\\s*\\{?${symbol}\\}?`, "gi");
    const handlerMatches = searchLines.filter((line) =>
      handlerPattern.test(line),
    );
    if (handlerMatches.length > 0) {
      usagePatterns.push(`${symbol} is used as an event handler`);
    }

    // Pattern 9: Async/await - await service.method()
    const awaitPattern = new RegExp(`await\\s+\\w*${symbol}`, "gi");
    const awaitMatches = searchLines.filter((line) => awaitPattern.test(line));
    if (awaitMatches.length > 0) {
      usagePatterns.push(`${symbol} is awaited (async operation)`);
    }
  }

  return usagePatterns.length > 0
    ? usagePatterns.join("; ")
    : "No clear usage pattern detected";
}
