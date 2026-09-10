import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "../react/ReactComponentScanner";

// Captures relative imports: import X / import { X, Y } / import * as X from './path'
const IMPORT_LINE =
  /import\s+(?:(?:\*\s+as\s+(\w+))|(?:\{([^}]+)\})|(\w+))(?:\s*,\s*(?:\{([^}]+)\}|(\w+)))?\s+from\s+['"](\.[^'"]+)['"]/g;

export class RelationshipScanner implements Scanner {
  readonly facetName = "relationships";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];

    // Build a set of all known internal file basenames for filtering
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

    const seen = new Set<string>();
    const rows: string[][] = [];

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

          const rels = extractRelationships(
            content,
            fromName,
            rel,
            rootDir,
            filePath,
            allFiles,
          );
          for (const r of rels) {
            const key = `${r[0]}→${r[1]}`;
            if (!seen.has(key)) {
              seen.add(key);
              rows.push(r);
            }
          }
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    return {
      table: new TableStructure(
        "relationships",
        ["From", "To", "Relation", "File"],
        rows,
      ),
      errors,
    };
  }
}

function extractRelationships(
  content: string,
  fromName: string,
  fromRel: string,
  rootDir: string,
  fromAbsPath: string,
  allFiles: Map<string, string>,
): string[][] {
  const rows: string[][] = [];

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

    // Direct file match
    if (allFiles.has(toBasename) && toBasename !== "index") {
      const toRel = allFiles.get(toBasename)!;
      const toName = path.basename(toRel, path.extname(toRel));
      if (fromName === toName) continue;
      const symbols = extractSymbols(namespace, defaultImp, named);
      const relation = inferRelation(symbols);
      rows.push([fromName, toName, relation, fromRel]);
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
          const key = `${fromName}\u2192${toName}`;
          if (!rows.some((r) => r[0] === fromName && r[1] === toName)) {
            rows.push([fromName, toName, inferRelation([sym]), fromRel]);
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

function inferRelation(symbols: string[]): string {
  if (symbols.some((s) => s.startsWith("use"))) return "uses";
  if (symbols.some((s) => /Service$|Repository$|Provider$/.test(s)))
    return "injects";
  return "imports";
}
