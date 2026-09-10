import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "../react/ReactComponentScanner";

// NestJS controller: @Controller('path') export class FooController
const NEST_CONTROLLER = /@Controller\s*\(\s*['"`]?([^'"`)\s]*)['"`]?\s*\)/;
const CLASS_NAME = /export\s+class\s+(\w+)/;
// Count HTTP method decorators per controller
const HTTP_METHOD_COUNT = /@(?:Get|Post|Put|Delete|Patch|Options|Head)\s*\(/g;
// Constructor injections (NestJS DI)
const CONSTRUCTOR_PARAMS = /constructor\s*\(\s*([\s\S]*?)\s*\)\s*\{/;
const INJECT_PARAM = /(?:private|protected|public|readonly)\s+\w+\s*:\s*(\w+)/g;

export class NodeControllerScanner implements Scanner {
  readonly facetName = "node_controllers";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const rows: string[][] = [];

    for (const dir of scanDirectories) {
      const absDir = path.resolve(rootDir, dir);
      const files = collectFiles(absDir, [".ts", ".js"], errors).filter((f) =>
        /\.controller\.(ts|js)$/.test(f),
      );

      for (const filePath of files) {
        try {
          const content = fs.readFileSync(filePath, "utf-8");
          const rel = path.relative(rootDir, filePath).replace(/\\/g, "/");

          const controllerMatch = NEST_CONTROLLER.exec(content);
          if (!controllerMatch) continue;

          const baseRoute = controllerMatch[1] || "/";
          const classMatch = CLASS_NAME.exec(content);
          const name = classMatch
            ? classMatch[1]
            : path.basename(filePath, path.extname(filePath));

          const methodCount = (content.match(HTTP_METHOD_COUNT) ?? []).length;
          const injects = extractInjections(content);

          rows.push([
            name,
            rel,
            "-",
            `/${baseRoute}`,
            String(methodCount),
            injects,
          ]);
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    return {
      table: new TableStructure(
        "node_controllers",
        ["Name", "File", "Purpose", "Base_Route", "Methods_Count", "Injects"],
        rows,
      ),
      errors,
    };
  }
}

function extractInjections(content: string): string {
  const ctorMatch = CONSTRUCTOR_PARAMS.exec(content);
  if (!ctorMatch) return "-";
  const injected: string[] = [];
  INJECT_PARAM.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INJECT_PARAM.exec(ctorMatch[1]))) {
    injected.push(m[1]);
  }
  return injected.length ? injected.join(",") : "-";
}
