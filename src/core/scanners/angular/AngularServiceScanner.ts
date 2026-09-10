import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "../react/ReactComponentScanner";

// Matches @Injectable / @Pipe / @Directive decorators + class name
const SERVICE_BLOCK =
  /@(?:Injectable|Pipe|Directive)\s*\([\s\S]*?\)\s*export\s+class\s+(\w+)/g;
const CONSTRUCTOR_PARAMS = /constructor\s*\(\s*([\s\S]*?)\s*\)\s*\{/;
const INJECT_PARAM = /(?:private|protected|public|readonly)\s+\w+\s*:\s*(\w+)/g;
// Extracts public method names (excludes constructor, lifecycle hooks)
const PUBLIC_METHOD =
  /(?:^|\s)(?:async\s+)?(?!constructor|ngOn|ngAfter|ngDoCheck)([a-z]\w+)\s*\([^)]*\)\s*(?::\s*[\w<>,\s[\]]+)?\s*\{/gm;

export class AngularServiceScanner implements Scanner {
  readonly facetName = "angular_services";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const rows: string[][] = [];

    for (const dir of scanDirectories) {
      const absDir = path.resolve(rootDir, dir);
      // Angular services end in .service.ts, .pipe.ts, .directive.ts, or .guard.ts
      const files = collectFiles(absDir, [".ts"], errors).filter((f) =>
        /\.(service|pipe|directive|guard|resolver|interceptor)\.ts$/.test(f),
      );

      for (const filePath of files) {
        try {
          const content = fs.readFileSync(filePath, "utf-8");
          const rel = path.relative(rootDir, filePath).replace(/\\/g, "/");

          SERVICE_BLOCK.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = SERVICE_BLOCK.exec(content))) {
            const className = m[1];
            const methods = extractMethods(content);
            const injects = extractInjections(content);
            rows.push([className, rel, "-", methods, injects]);
          }
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    return {
      table: new TableStructure(
        "angular_services",
        ["Name", "File", "Purpose", "Methods", "Injects"],
        rows,
      ),
      errors,
    };
  }
}

function extractMethods(content: string): string {
  const methods: string[] = [];
  PUBLIC_METHOD.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PUBLIC_METHOD.exec(content))) {
    methods.push(m[1]);
  }
  return methods.slice(0, 6).join(",") || "-";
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
