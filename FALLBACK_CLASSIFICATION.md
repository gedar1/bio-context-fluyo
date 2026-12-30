# Fallback Classification with TypeSafe AI

When no entities are detected by regex-based scanners, Fluyo Context uses AI fallback to classify the project. This document compares the two approaches and explains the improvements.

## Comparison: TypeSafe vs Traditional LLM

| Aspect | Traditional LLM (Copilot) | TypeSafe Jev |
|--------|---------------------------|--------------|
| **Output** | Text generation → parsing | Structured, typed answers |
| **Latency** | 5-10 seconds | 70-500ms (10-20x faster) |
| **Cost** | ~$0.50-2/million tokens | $0.042/million tokens (10-15x cheaper) |
| **Confidence** | Not reliable | Calibrated confidence scores |
| **Parsing** | Fragile regex parsing | No parsing needed |
| **Parallel questions** | Sequential (slow) | Parallel (single API call) |

## How It Works

### TypeSafeFallbackScanner Architecture

```
┌─────────────────────────────────────────────────────────┐
│              TypeSafeFallbackScanner                     │
├─────────────────────────────────────────────────────────┤
│  1. Build file tree (extract directory structure)       │
│  2. Sample key files (top 80 lines from important files)│
│                                                          │
│  3. TypeSafe Jev Classification (single API call)       │
│     ├─ Choice: projectType (8 options)                  │
│     ├─ Choice: mainFramework (9 options)                │
│     ├─ Noul: isServerless (true/false)                  │
│     ├─ Noul: usesCleanArchitecture (true/false)         │
│     ├─ Noul: hasDependencyInjection (true/false)        │
│     ├─ Noul: hasTests (true/false)                      │
│     └─ Score: complexityLevel (1-5)                     │
│                                                          │
│  4. If confidence >= 0.7:                               │
│     └─ Generate TOON from structured answers            │
│                                                          │
│  5. If confidence < 0.7 OR TypeSafe unavailable:        │
│     └─ Fall back to traditional LLM                     │
└─────────────────────────────────────────────────────────┘
```

### Parallel Questions in One Call

TypeSafe Jev evaluates all 7 questions in parallel against the same state:

```typescript
const response = await sdkClient.systemOne({
  state: {
    project_name: "my-api",
    file_tree: "src/\n  controllers/\n  services/",
    file_contents: "// key file contents..."
  },
  questions: {
    projectType: choice("What type of project?", { /* 8 options */ }),
    mainFramework: choice("What framework?", { /* 9 options */ }),
    isServerless: noul("Uses serverless?"),
    usesCleanArch: noul("Uses clean architecture?"),
    hasDI: noul("Has dependency injection?"),
    hasTests: noul("Has tests?"),
    complexity: score("Complexity level?", { 1, 2, 3, 4, 5 })
  }
});
```

**Latency**: 70-500ms for all 7 questions (not 7x slower!)

## Project Types Detected

| Type | Description |
|------|-------------|
| `api-rest` | REST API backend service |
| `api-graphql` | GraphQL API backend |
| `lambda` | Serverless lambda functions |
| `cli` | Command-line interface tool |
| `frontend` | Frontend web application |
| `library` | Reusable library or package |
| `backend-service` | General backend service |
| `fullstack` | Full-stack application |

## Frameworks Detected

| Framework | Description |
|-----------|-------------|
| `react` | React (CRA, Vite, etc.) |
| `nextjs` | Next.js |
| `angular` | Angular |
| `vue` | Vue.js |
| `node-express` | Node.js with Express |
| `nestjs` | NestJS |
| `fastify` | Fastify |
| `serverless` | Serverless Framework / Lambda |
| `generic` | No specific framework |

## Output Format

### TypeSafe Classification Output

```toon
--- meta
Key | Value
Project | my-api
Type | api-rest
Framework | node-express
Serverless | false
CleanArch | true
DI | true
Tests | true
Complexity | 3
Confidence | 0.89

--- entities
Name | Type | File | Purpose
UserService | service | src/services/UserService.ts | Business logic service
UserController | controller | src/controllers/UserController.ts | Request handler
UserRepository | repository | src/repositories/UserRepository.ts | Data access layer
```

### Cost Comparison

For a typical project with 5000 tokens of file tree + sample content:

| Method | Input Cost | Output Cost | Total |
|--------|-----------|-------------|-------|
| **TypeSafe** | $0.00021 | $0.00 (free) | **$0.00021** |
| **Traditional LLM** | $0.0025 | $0.005 | **$0.0075** |

**Savings**: ~35x cheaper with TypeSafe

## Configuration

### Basic Setup

```json
{
  "fluyo-context.typesafeApiKey": "your-api-key",
  "fluyo-context.enableSemanticScanning": true
}
```

### Classification Mode Options

```json
{
  "fluyo-context.fallbackClassificationMode": "auto" | "typesafe-only" | "llm-only"
}
```

| Mode | Behavior |
|------|----------|
| `auto` (default) | Try TypeSafe first, fall back to LLM if confidence < 0.7 or unavailable |
| `typesafe-only` | Only use TypeSafe, fail if unavailable |
| `llm-only` | Only use traditional LLM (Copilot) |

## When to Use Each Mode

### Use `auto` (recommended) when:
- You want the best of both worlds
- Fast classification when TypeSafe is confident
- Graceful fallback when uncertain

### Use `typesafe-only` when:
- You want guaranteed speed (< 500ms)
- Cost optimization is critical
- You don't have Copilot access

### Use `llm-only` when:
- You want maximum detail in entity descriptions
- TypeSafe consistently returns low confidence
- You're willing to wait for richer output

## Confidence-Gated Fallback

The scanner automatically falls back to LLM when:

1. **Low confidence**: TypeSafe returns confidence < 0.7
2. **API unavailable**: Network error or API down
3. **No API key**: `typesafeApiKey` not configured

This ensures you always get results, even if TypeSafe isn't perfect.

## Example: Classifying a NestJS API

**Input state:**
```
project_name: "user-management-api"
file_tree:
  src/
    controllers/
      user.controller.ts
    services/
      user.service.ts
    repositories/
      user.repository.ts
    entities/
      user.entity.ts
    modules/
      user.module.ts
```

**TypeSafe Jev response (150ms):**
```json
{
  "projectType": { "choice": "api-rest", "confidence": 0.94 },
  "mainFramework": { "choice": "nestjs", "confidence": 0.91 },
  "isServerless": { "noul": 0.12 },
  "usesCleanArch": { "noul": 0.85 },
  "hasDependencyInjection": { "noul": 0.92 },
  "hasTests": { "noul": 0.78 },
  "complexityLevel": { "score": 3.2 }
}
```

**Generated TOON:**
```toon
--- meta
Key | Value
Project | user-management-api
Type | api-rest
Framework | nestjs
Serverless | false
CleanArch | true
DI | true
Tests | true
Complexity | 3
Confidence | 0.91
```

## Benefits Summary

✅ **10-20x faster**: 70-500ms vs 5-10 seconds  
✅ **10-15x cheaper**: $0.042/million vs $0.50-2/million  
✅ **No parsing**: Structured output, no regex fragility  
✅ **Confidence scores**: Know when to trust the results  
✅ **Parallel evaluation**: 7 questions in one call  
✅ **Graceful fallback**: Always works even if TypeSafe fails  

## Troubleshooting

### "TypeSafe classification failed"

Check:
1. API key is valid: `fluyo-context.typesafeApiKey`
2. Network connectivity
3. TypeSafe status: https://status.typesafe.ai

### Low confidence scores (< 0.7)

This may indicate:
- Unusual project structure
- Mixed frameworks/technologies
- Insufficient file samples

The scanner automatically falls back to LLM in these cases.

### Want richer entity descriptions?

Set mode to `llm-only` for more detailed Purpose values:

```json
{
  "fluyo-context.fallbackClassificationMode": "llm-only"
}
```

## Resources

- [TypeSafe AI Documentation](https://docs.typesafe.ai/introduction)
- [TypeSafe Primitives Guide](https://docs.typesafe.ai/primitives)
- [Confidence-Gated Routing Pattern](https://docs.typesafe.ai/patterns)
