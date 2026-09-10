import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "../react/ReactComponentScanner";

// Covers app.use("/prefix", createRoutes(...)) and global middleware mounts.
const EXPRESS_MOUNT =
  /\b(?:app|router)\.use\s*\(\s*(?:(['"`])([^'"`]+)\1\s*,\s*)?([\s\S]*?)\)\s*;/g;
const ROUTER_FACTORY = /\b(create[A-Z_$][\w$]*Routes)\b/;
const MIDDLEWARE =
  /\b([A-Za-z_$][\w$]*(?:Middleware|Guard|Handler|validate|json|urlencoded))\b/g;

export class NodeMountScanner implements Scanner {
  readonly facetName = "node_mounts";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const rows: string[][] = [];

    for (const directory of scanDirectories) {
      const files = collectFiles(
        path.resolve(rootDir, directory),
        [".ts", ".js"],
        errors,
      );

      for (const filePath of files) {
        try {
          const content = fs.readFileSync(filePath, "utf-8");
          const file = path.relative(rootDir, filePath).replace(/\\/g, "/");
          EXPRESS_MOUNT.lastIndex = 0;
          let match: RegExpExecArray | null;

          while ((match = EXPRESS_MOUNT.exec(content))) {
            const mount = match[2] || "/";
            const target = match[3].replace(/\s+/g, " ").trim();
            const router = target.match(ROUTER_FACTORY)?.[1] ?? "-";
            const middleware = router === "-" ? extractMiddleware(target) : "-";
            if (router === "-" && middleware === "-") continue;

            const name = `${file}#${mount}:${router !== "-" ? router : middleware}`;
            rows.push([name, mount, router, middleware, file]);
          }
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    return {
      table: new TableStructure(
        this.facetName,
        ["Name", "Mount", "Router", "Middleware", "File"],
        deduplicateRows(rows),
      ),
      errors,
    };
  }
}

function extractMiddleware(target: string): string {
  const names = new Set<string>();
  MIDDLEWARE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MIDDLEWARE.exec(target))) names.add(match[1]);
  return names.size ? [...names].join(",") : "-";
}

function deduplicateRows(rows: string[][]): string[][] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = row.join("\u0000");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
