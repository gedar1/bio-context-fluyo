import { TableStructure } from "../../TableStructure";
import { Scanner, ScanResult } from "../Scanner";
import { scanArchitectureComponents } from "./ArchitectureComponentUtils";

/**
 * Scanner for applications derived from BioCore's layered conventions.
 * It intentionally describes layers and contracts, not Motofleet business
 * names, so the facet can be reused by other projects with the same shape.
 */
export class BioCoreApplicationScanner implements Scanner {
  readonly facetName = "biocore_application_components";

  async scan(rootDir: string, scanDirectories: string[]): Promise<ScanResult> {
    const result = scanArchitectureComponents(
      rootDir,
      scanDirectories,
      "biocore-application",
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
