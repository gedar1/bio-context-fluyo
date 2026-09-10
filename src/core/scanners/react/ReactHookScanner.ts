import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "./ReactComponentScanner";

const HOOK_FUNC = /export\s+(?:default\s+)?function\s+(use\w+)/g;
const HOOK_ARROW = /export\s+const\s+(use\w+)\s*(?::[^=]+)?\s*=/g;
// Explicit return type: both arrow and classic function forms
const RETURN_ARROW = /\)\s*:\s*([\w<>\[\]]+)\s*=>/;
const RETURN_FUNC = /\)\s*:\s*([\w<>\[\]]+)\s*\{/;
// Last return statement keys when no annotation exists
const RETURN_KEYS = /return\s*\{\s*([^}]{0,160})\}/;

export class ReactHookScanner implements Scanner {
  readonly facetName = "react_hooks";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const rows: string[][] = [];

    for (const dir of scanDirectories) {
      const absDir = path.resolve(rootDir, dir);
      // Hook files match use*.ts or use*.tsx
      const allFiles = collectFiles(absDir, [".ts", ".tsx"], errors);
      const hookFiles = allFiles.filter((f) => /[/\\]use[A-Z]/.test(f));

      for (const filePath of hookFiles) {
        try {
          const content = fs.readFileSync(filePath, "utf-8");
          const rel = path.relative(rootDir, filePath).replace(/\\/g, "/");
          const names = extractHookNames(content);
          if (names.length === 0) continue;

          const returnType = extractReturnType(content);

          for (const name of names) {
            rows.push([name, rel, "-", returnType]);
          }
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    return {
      table: new TableStructure(
        "react_hooks",
        ["Name", "File", "Purpose", "Returns"],
        rows,
      ),
      errors,
    };
  }
}

function extractHookNames(content: string): string[] {
  const names = new Set<string>();
  let m: RegExpExecArray | null;

  HOOK_FUNC.lastIndex = 0;
  while ((m = HOOK_FUNC.exec(content))) names.add(m[1]);

  HOOK_ARROW.lastIndex = 0;
  while ((m = HOOK_ARROW.exec(content))) names.add(m[1]);

  return [...names];
}

function extractReturnType(content: string): string {
  const TRIVIAL = new Set(["void", "any", "unknown", "never", "undefined"]);

  // 1. Explicit annotation on arrow or classic function
  const arrow = RETURN_ARROW.exec(content);
  const func = RETURN_FUNC.exec(content);
  const match = arrow ?? func;
  if (match) {
    const t = match[1].trim();
    if (!TRIVIAL.has(t)) return t.slice(0, 60);
  }

  // 2. Infer from return { key1, key2, ... } — extract property names
  const objMatch = RETURN_KEYS.exec(content);
  if (objMatch) {
    const keys = objMatch[1]
      .split(",")
      .map((k) =>
        k
          .trim()
          .split(":")[0]
          .trim()
          .replace(/^\.\.\./, ""),
      )
      .filter((k) => /^\w+$/.test(k))
      .slice(0, 5);
    if (keys.length > 0) return `{ ${keys.join(", ")} }`;
  }

  return "object";
}
