import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "../react/ReactComponentScanner";

// Matches @Component({ selector: 'app-foo', ... }) export class FooComponent
const COMPONENT_BLOCK =
  /@Component\s*\(\s*\{([\s\S]*?)\}\s*\)\s*export\s+class\s+(\w+)/g;
const SELECTOR = /selector\s*:\s*['"`]([^'"`]+)['"`]/;
const CONSTRUCTOR_PARAMS = /constructor\s*\(\s*([\s\S]*?)\s*\)\s*\{/;
const INJECT_PARAM = /(?:private|protected|public|readonly)\s+\w+\s*:\s*(\w+)/g;

export class AngularComponentScanner implements Scanner {
  readonly facetName = "angular_components";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const rows: string[][] = [];

    for (const dir of scanDirectories) {
      const absDir = path.resolve(rootDir, dir);
      const files = collectFiles(absDir, [".ts"], errors).filter((f) =>
        f.endsWith(".component.ts"),
      );

      for (const filePath of files) {
        try {
          const content = fs.readFileSync(filePath, "utf-8");
          const rel = path.relative(rootDir, filePath).replace(/\\/g, "/");

          COMPONENT_BLOCK.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = COMPONENT_BLOCK.exec(content))) {
            const decoratorBody = m[1];
            const className = m[2];
            const selectorMatch = SELECTOR.exec(decoratorBody);
            const selector = selectorMatch ? selectorMatch[1] : "-";
            const injects = extractInjections(content);
            rows.push([className, rel, "-", selector, injects]);
          }
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    return {
      table: new TableStructure(
        "angular_components",
        ["Name", "File", "Purpose", "Selector", "Injects"],
        rows,
      ),
      errors,
    };
  }
}

function extractInjections(content: string): string {
  const ctorMatch = CONSTRUCTOR_PARAMS.exec(content);
  if (!ctorMatch) return "-";

  const params = ctorMatch[1];
  const injected: string[] = [];
  INJECT_PARAM.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INJECT_PARAM.exec(params))) {
    injected.push(m[1]);
  }
  return injected.length ? injected.join(",") : "-";
}
