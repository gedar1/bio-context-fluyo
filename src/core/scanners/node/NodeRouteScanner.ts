import * as fs from "node:fs";
import * as path from "node:path";
import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { collectFiles } from "../react/ReactComponentScanner";

// NestJS method-level decorators with optional path
const NEST_ROUTE =
  /@(Get|Post|Put|Delete|Patch|Options|Head)\s*\(\s*['"`]?([^'"`)\s]*)['"`]?\s*\)/g;
// Method name following a route decorator
const METHOD_AFTER_DECORATOR =
  /@(?:Get|Post|Put|Delete|Patch|Options|Head)[^)]*\)\s*(?:async\s+)?(\w+)\s*\(/g;
// Express / Fastify style: router.get('/path', ...) or app.post('/path', ...)
const EXPRESS_ROUTE =
  /(?:router|app)\.(get|post|put|delete|patch|options)\s*\(\s*['"`]([^'"`]+)['"`]/gi;

export class NodeRouteScanner implements Scanner {
  readonly facetName = "node_routes";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const errors: string[] = [];
    const rows: string[][] = [];

    for (const dir of scanDirectories) {
      const absDir = path.resolve(rootDir, dir);
      const files = collectFiles(absDir, [".ts", ".js"], errors).filter((f) =>
        /\.(controller|router|routes?)\.(ts|js)$/.test(f),
      );

      for (const filePath of files) {
        try {
          const content = fs.readFileSync(filePath, "utf-8");
          const rel = path.relative(rootDir, filePath).replace(/\\/g, "/");

          // Extract NestJS routes
          const nestRoutes = extractNestRoutes(content, rel);
          rows.push(...nestRoutes);

          // Extract Express routes
          const expressRoutes = extractExpressRoutes(content, rel);
          rows.push(...expressRoutes);
        } catch (err) {
          errors.push(`${filePath}: ${(err as Error).message}`);
        }
      }
    }

    return {
      table: new TableStructure(
        "node_routes",
        ["RouteId", "Method", "Path", "Handler", "File", "Purpose"],
        rows,
      ),
      errors,
    };
  }
}

function extractNestRoutes(content: string, file: string): string[][] {
  const rows: string[][] = [];
  const methods: string[] = [];

  // Collect handler names
  METHOD_AFTER_DECORATOR.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = METHOD_AFTER_DECORATOR.exec(content))) {
    methods.push(m[1]);
  }

  NEST_ROUTE.lastIndex = 0;
  let idx = 0;
  while ((m = NEST_ROUTE.exec(content))) {
    const httpMethod = m[1].toUpperCase();
    const routePath = m[2] ? normalizeRoutePath(m[2]) : "/";
    const handler = methods[idx] ?? "-";
    const routeId = `${file}#${httpMethod}:${routePath}`;
    rows.push([routeId, httpMethod, routePath, handler, file, "-"]);
    idx++;
  }

  return rows;
}

function extractExpressRoutes(content: string, file: string): string[][] {
  const rows: string[][] = [];
  EXPRESS_ROUTE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = EXPRESS_ROUTE.exec(content))) {
    const method = m[1].toUpperCase();
    const routePath = normalizeRoutePath(m[2]);
    const routeId = `${file}#${method}:${routePath}`;
    rows.push([routeId, method, routePath, "-", file, "-"]);
  }
  return rows;
}

function normalizeRoutePath(routePath: string): string {
  if (!routePath || routePath === "/") return "/";
  return `/${routePath.replace(/^\/+/, "")}`;
}
