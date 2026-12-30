# Semantic Relationship Scanning with TypeSafe AI

Fluyo Context now supports semantic relationship classification using TypeSafe AI's Jev model, going beyond simple import detection to understand the true nature of code relationships.

## What's New

### Semantic Relationship Types

The new `SemanticRelationshipScanner` can identify these relationship types:

| Relation | Description | Example |
|----------|-------------|---------|
| `imports` | Generic import of utilities, types, or constants | `import { format } from './utils'` |
| `uses` | Uses a hook, utility function, or helper | `import { useAuth } from './hooks'` |
| `injects` | Dependency injection of a service, repository, or provider | `import { UserService } from './services'` |
| `extends` | Class inheritance or interface implementation | `import { BaseComponent } from './base'` |
| `implements` | Implements an interface or extends a base class | `import { IUserRepository } from './interfaces'` |
| `calls` | Direct function/method call relationship | `import { validateEmail } from './validators'` |
| `configures` | Configuration or setup relationship | `import { DatabaseConfig } from './config'` |
| `renders` | Component rendering relationship (React/Angular) | `import { Header } from './components'` |

### Confidence Scores

Each relationship classification includes a confidence score (0.0-1.0):

- **High confidence (≥0.7)**: TypeSafe Jev classification is used
- **Low confidence (<0.7)**: Falls back to heuristic-based classification

## Setup

### 1. Get a TypeSafe API Key

1. Visit [https://typesafe.ai](https://typesafe.ai)
2. Sign up for an account
3. Generate an API key from your dashboard

### 2. Configure Fluyo Context

Add your API key to VS Code settings:

```json
{
  "fluyo-context.typesafeApiKey": "your-api-key-here",
  "fluyo-context.enableSemanticScanning": true
}
```

Or configure via VS Code UI:
1. Open Settings (Ctrl+,)
2. Search for "Fluyo Context"
3. Enter your TypeSafe API Key
4. Ensure "Enable Semantic Scanning" is checked

### 3. Generate Context

Run "Fluyo: Generate Project Context" as usual. The scanner will:

1. Detect all import relationships
2. Send batches of relationships to TypeSafe Jev
3. Classify each relationship semantically
4. Output a `semantic_relationships.toon` file

## Output Format

The `semantic_relationships.toon` file includes a Confidence column:

```toon
--- semantic_relationships
From | To | Relation | Confidence | File
UserService | AuthRepository | injects | 0.92 | src/services/UserService.ts
Dashboard | useAuth | uses | 0.87 | src/components/Dashboard.tsx
Button | Icon | renders | 0.95 | src/components/Button.tsx
```

## How It Works

### Architecture

```
┌─────────────────────────────────────────────────────────┐
│                ContextGeneratorService                   │
├─────────────────────────────────────────────────────────┤
│  1. Detect imports via AST/regex                        │
│     └─→ Fast, deterministic, free                       │
│                                                          │
│  2. Extract context (5 lines around each import)        │
│                                                          │
│  3. TypeSafe Jev Classification (batch, 20 per call)    │
│     └─→ Choice primitive: 8 relationship types          │
│     └─→ Confidence-gated fallback to heuristics         │
│                                                          │
│  4. Output semantic_relationships.toon                  │
└─────────────────────────────────────────────────────────┘
```

### Cost & Performance

- **Latency**: 70-500ms per batch (20 relationships)
- **Cost**: $0.042 per million input tokens (output is free)
- **Batching**: Up to 20 relationships per API call

For a typical project with 100 relationships:
- ~5 API calls
- ~2-3 seconds total
- < $0.001 cost

### Confidence-Gated Fallback

The scanner uses a hybrid approach:

1. **Try TypeSafe Jev**: Send code context to Jev for classification
2. **Check confidence**: If ≥ 0.7, use Jev's classification
3. **Fallback**: If < 0.7 or API unavailable, use heuristics

This ensures:
- High accuracy when TypeSafe is confident
- Always produces results even if API is unavailable
- Cost-effective (no wasted API calls on low-confidence cases)

## Troubleshooting

### "TypeSafe API key not configured"

Add your API key to settings:
```json
{
  "fluyo-context.typesafeApiKey": "your-api-key"
}
```

### "TypeSafe classification failed"

Check:
1. API key is valid
2. Network connectivity
3. TypeSafe service status at [https://status.typesafe.ai](https://status.typesafe.ai)

### Low confidence scores

This may indicate:
- Ambiguous import patterns
- Unusual naming conventions
- Missing code context

The scanner will automatically fall back to heuristics in these cases.

## Disabling Semantic Scanning

To disable and use only heuristic-based relationship detection:

```json
{
  "fluyo-context.enableSemanticScanning": false
}
```

This will use the original `RelationshipScanner` instead.

## API Reference

### TypeSafeClient

The `TypeSafeClient` wrapper provides typed methods for semantic analysis:

```typescript
import { getTypeSafeClient } from './services/TypeSafeClient';

const client = getTypeSafeClient();

// Check if ready
if (client.isReady()) {
  // Classify a single relationship
  const classification = await client.classifyRelationship({
    fromFile: 'UserService.ts',
    toFile: 'AuthRepository.ts',
    importedSymbols: ['AuthRepository'],
    codeSnippet: 'import { AuthRepository } from "./repositories"'
  });
  
  console.log(classification.relation); // "injects"
  console.log(classification.confidence); // 0.92
}
```

### SemanticRelationshipScanner

The scanner implements the standard `Scanner` interface:

```typescript
import { SemanticRelationshipScanner } from './core/scanners/common/SemanticRelationshipScanner';

const scanner = new SemanticRelationshipScanner({
  useSemantic: true // or false for heuristics-only
});

const result = await scanner.scan(rootDir, scanDirectories);
// result.table contains semantic_relationships data
```

## Future Enhancements

Potential improvements for future versions:

1. **Architectural importance scoring**: Score how critical each relationship is
2. **Circular dependency detection**: Identify cycles in the dependency graph
3. **Relationship strength**: Measure coupling strength between components
4. **Change impact analysis**: Predict affected components when a file changes

## Resources

- [TypeSafe AI Documentation](https://docs.typesafe.ai/introduction)
- [TypeSafe Primitives](https://docs.typesafe.ai/primitives)
- [Jev Model Guide](https://docs.typesafe.ai/quick-start)
