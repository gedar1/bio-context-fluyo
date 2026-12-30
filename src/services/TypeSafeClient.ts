import * as vscode from "vscode";
import {
  TypeSafeClient as SDKClient,
  choice,
  score,
  noul,
} from "@typesafe-ai/sdk";

/**
 * Wrapper for TypeSafe AI client that handles API key configuration
 * and provides typed methods for semantic analysis.
 */
export class TypeSafeClient {
  private client: SDKClient | null = null;
  private lastError: string | null = null;

  constructor() {
    this.initializeClient();
  }

  private initializeClient(): void {
    const config = vscode.workspace.getConfiguration("fluyo-context");
    const apiKey: string | undefined = config.get("typesafeApiKey");
    const allowProjectData: boolean =
      config.get("typesafeAllowProjectData") ?? false;

    if (!allowProjectData) {
      this.lastError =
        "TypeSafe integration disabled until project-data consent is enabled.";
      return;
    }

    if (!apiKey) {
      this.lastError =
        "TypeSafe API key not configured. Set fluyo-context.typesafeApiKey in settings.";
      return;
    }

    try {
      this.client = new SDKClient({ apiKey });
      this.lastError = null;
    } catch (err) {
      this.lastError = `Failed to initialize TypeSafe client: ${(err as Error).message}`;
      this.client = null;
    }
  }

  /**
   * Check if the client is properly initialized and ready to use.
   */
  isReady(): boolean {
    if (!this.client) {
      this.initializeClient(); // Try to reinitialize in case config changed
    }
    return this.client !== null;
  }

  /**
   * Get the last error message if the client is not ready.
   */
  getLastError(): string | null {
    return this.lastError;
  }

  /**
   * Get the underlying SDK client for advanced usage.
   * Returns null if not initialized.
   */
  getSDKClient(): SDKClient | null {
    return this.client;
  }

  /**
   * Classify the semantic relationship between two code entities.
   * Returns a typed choice with confidence score.
   */
  async classifyRelationship(state: {
    fromFile: string;
    toFile: string;
    importedSymbols: string[];
    codeSnippet?: string;
  }): Promise<RelationshipClassification | null> {
    if (!this.client) {
      this.initializeClient();
      if (!this.client) return null;
    }

    try {
      const response = await this.client.systemOne({
        state: {
          from_file: state.fromFile,
          to_file: state.toFile,
          imported_symbols: state.importedSymbols as string[],
          code_snippet: state.codeSnippet || null,
        },
        questions: {
          relation: choice(
            "What is the semantic relationship between these two code files based on the import?",
            {
              imports: "Generic import of utilities, types, or constants",
              uses: "Uses a hook, utility function, or helper from another module",
              injects:
                "Dependency injection of a service, repository, or provider",
              extends: "Class inheritance or interface implementation",
              implements: "Implements an interface or extends a base class",
              calls: "Direct function/method call relationship",
              configures: "Configuration or setup relationship",
              renders: "Component rendering relationship (React/Angular)",
            },
          ),
        },
      });

      const answer = response.answers.relation;
      return {
        relation: answer.choice as SemanticRelation,
        confidence: answer.confidence ?? 0.5,
        probabilities: answer.probabilities,
      };
    } catch (err) {
      this.lastError = `TypeSafe API error: ${(err as Error).message}`;
      return null;
    }
  }

  /**
   * Batch classify multiple relationships in a single API call.
   * This is more efficient than multiple individual calls.
   */
  async classifyRelationshipsBatch(
    relationships: Array<{
      id: string;
      fromFile: string;
      toFile: string;
      importedSymbols: string[];
      codeSnippet?: string;
      usageContext?: string;
    }>,
  ): Promise<Map<string, RelationshipClassification>> {
    const results = new Map<string, RelationshipClassification>();

    if (!this.client) {
      this.initializeClient();
      if (!this.client) return results;
    }

    if (relationships.length === 0) return results;

    try {
      // Build questions object with one question per relationship
      const questions: Record<string, ReturnType<typeof choice>> = {};
      const state = {
        relationships: relationships.map((r) => ({
          id: r.id,
          from_file: r.fromFile,
          to_file: r.toFile,
          imported_symbols: r.importedSymbols as string[],
          code_snippet: r.codeSnippet || null,
          usage_context: r.usageContext || null,
        })),
      };

      for (const rel of relationships) {
        // Enhanced prompt that includes usage context
        const contextHint = rel.usageContext
          ? ` Usage patterns: ${rel.usageContext}`
          : "";

        questions[`rel_${rel.id}`] = choice(
          `Analyze the DATA FLOW relationship from "${rel.fromFile}" to "${rel.toFile}". 
Imported: ${rel.importedSymbols.join(", ")}.${contextHint}

Focus on how data/control flows between these modules at runtime, not just static imports:
- If functions are CALLED, choose "calls"
- If components are RENDERED (React/Angular), choose "renders"  
- If hooks are USED for state/effects, choose "uses"
- If services/repositories are INJECTED as dependencies, choose "injects"
- If classes are EXTENDED or interfaces IMPLEMENTED, choose "implements"
- If configuration is passed/setup, choose "configures"
- Otherwise, choose "imports" for generic imports

What is the semantic relationship?`,
          {
            calls:
              "Function/method is invoked - data flows through function calls",
            renders:
              "Component renders another component - UI composition relationship",
            uses: "Uses hook, utility, or helper - functional dependency for logic/state",
            injects:
              "Service/repository injected as dependency - architectural dependency injection",
            implements:
              "Implements interface or extends class - OOP inheritance relationship",
            configures:
              "Provides configuration, settings, or initialization - setup relationship",
            imports:
              "Generic import of types, constants, or utilities - static reference only",
          },
        );
      }

      const response = await this.client.systemOne({ state, questions });

      // Extract answers for each relationship
      for (const rel of relationships) {
        const answer = response.answers[`rel_${rel.id}`];
        if (answer) {
          results.set(rel.id, {
            relation: answer.choice as SemanticRelation,
            confidence: answer.confidence ?? 0.5,
            probabilities: answer.probabilities,
          });
        }
      }

      return results;
    } catch (err) {
      this.lastError = `TypeSafe batch API error: ${(err as Error).message}`;
      return results;
    }
  }

  /**
   * Score the architectural importance of a relationship.
   * Useful for filtering out low-importance relationships.
   */
  async scoreArchitecturalImportance(state: {
    fromFile: string;
    toFile: string;
    relation: SemanticRelation;
    projectType: string;
  }): Promise<number | null> {
    if (!this.client) {
      this.initializeClient();
      if (!this.client) return null;
    }

    try {
      const response = await this.client.systemOne({
        state: {
          from_file: state.fromFile,
          to_file: state.toFile,
          relation: state.relation,
          project_type: state.projectType,
        },
        questions: {
          importance: score(
            "How architecturally important is this relationship for understanding the system?",
            [
              "Trivial import (e.g., type-only, constants)",
              "Low importance (utility functions)",
              "Moderate importance (shared logic)",
              "High importance (core business logic)",
              "Critical (architecture-defining relationship)",
            ],
          ),
        },
      });

      return response.answers.importance.score;
    } catch (err) {
      this.lastError = `TypeSafe scoring error: ${(err as Error).message}`;
      return null;
    }
  }
}

/**
 * Semantic relationship types that go beyond simple imports.
 */
export type SemanticRelation =
  | "imports"
  | "uses"
  | "injects"
  | "extends"
  | "implements"
  | "calls"
  | "configures"
  | "renders";

export interface RelationshipClassification {
  relation: SemanticRelation;
  confidence: number;
  probabilities: Record<string, number>;
}

/**
 * Singleton instance for reuse across the extension.
 */
let instance: TypeSafeClient | null = null;

export function getTypeSafeClient(): TypeSafeClient {
  if (!instance) {
    instance = new TypeSafeClient();
  }
  return instance;
}
