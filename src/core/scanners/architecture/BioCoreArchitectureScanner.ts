import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { scanArchitectureComponents } from "./ArchitectureComponentUtils";

export class BioCoreArchitectureScanner implements Scanner {
  readonly facetName = "biocore_components";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const result = scanArchitectureComponents(
      rootDir,
      scanDirectories,
      "biocore",
    );

    return {
      table: new TableStructure(
        this.facetName,
        ["Name", "Layer", "Kind", "File", "Contract", "Purpose"],
        result.rows,
      ),
      errors: result.errors,
    };
  }
}
