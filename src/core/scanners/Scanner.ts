import { TableStructure } from "../TableStructure";

export interface ScanResult {
  table: TableStructure;
  errors: string[];
}

export interface Scanner {
  readonly facetName: string;
  scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult>;
}
