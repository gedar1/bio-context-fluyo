# Enhanced TypeSafe Jev Context for Data Flow Analysis

## Overview

This enhancement improves the semantic relationship detection by providing **much richer context** to TypeSafe Jev, allowing it to infer **data flow relationships** (runtime behavior) rather than just static import relationships.

## What Changed

### 1. **Extended Context Window** (5 → 15 lines)
- Now captures more code around imports
- Gives Jev better understanding of how imports are used

### 2. **Usage Pattern Detection** (NEW!)
The scanner now extracts 9 types of usage patterns:

#### Pattern Detection:
1. **Function Calls**: `myFunction()` - detects when imported functions are invoked
2. **Method Calls**: `.myMethod()` - detects method invocations
3. **Component Rendering**: `<Component />` - detects React/Angular component usage
4. **Hook Usage**: `const {...} = useHook()` - detects React hook consumption
5. **Class Instantiation**: `new ClassName()` - detects object creation
6. **Dependency Injection**: `private service: Service` - detects constructor injection
7. **Props Passing**: `prop={value}` - detects data flow through React props
8. **Event Handlers**: `onClick={handler}` - detects callback assignments
9. **Async Operations**: `await service.method()` - detects async data flows

### 3. **Enhanced Jev Prompt**

#### Before:
```
What is the semantic relationship between file A and file B?
```

#### After:
```
Analyze the DATA FLOW relationship from "LoginComponent" to "AuthService". 
Imported: AuthService, login.
Usage patterns: AuthService() is called 2 time(s); Example: const auth = new AuthService(); 
login method is called 3 time(s); login is awaited (async operation)

Focus on how data/control flows between these modules at runtime, not just static imports:
- If functions are CALLED, choose "calls"
- If components are RENDERED, choose "renders"  
- If hooks are USED for state/effects, choose "uses"
- If services are INJECTED, choose "injects"
- ...
```

### 4. **Improved Choice Descriptions**

Each relationship type now has a clear, specific description focusing on **data flow**:

- `calls`: Function/method is invoked - **data flows through function calls**
- `renders`: Component renders another - **UI composition relationship**
- `uses`: Uses hook/utility - **functional dependency for logic/state**
- `injects`: Service injected - **architectural dependency injection**
- `implements`: Interface implementation - **OOP inheritance relationship**
- `configures`: Configuration/setup - **initialization relationship**
- `imports`: Generic import - **static reference only**

## Expected Improvements

### Before (Static Imports Only):
```
LoginComponent → AuthService: imports (confidence: 0.42)
AuthService → UserRepository: imports (confidence: 0.38)
UserRepository → Database: imports (confidence: 0.45)
```

Result: Clusters of isolated modules

### After (Data Flow Analysis):
```
LoginComponent → AuthService: calls (confidence: 0.89)
  ↳ Usage: AuthService.login() is called; awaited (async operation)

AuthService → UserRepository: injects (confidence: 0.85)
  ↳ Usage: UserRepository is injected as dependency; findByEmail() is called

UserRepository → Database: calls (confidence: 0.91)
  ↳ Usage: Database.query() is called 5 time(s); awaited
```

Result: Connected data flow graph showing how information moves through the application

## Example Use Cases

### React Application:
```
LoginPage renders LoginForm (confidence: 0.95)
LoginForm uses useAuth hook (confidence: 0.92)
useAuth calls AuthContext.login (confidence: 0.88)
AuthService calls api.post (confidence: 0.93)
```

### Clean Architecture Backend:
```
AuthController calls AuthService.login (confidence: 0.91)
AuthService injects UserRepository (confidence: 0.87)
UserRepository injects Database (confidence: 0.89)
```

### Dependency Injection:
```
ProductionServer injects TenantManager (confidence: 0.85)
TenantManager injects UnifiedCortex (confidence: 0.83)
UnifiedCortex injects CircuitBreaker (confidence: 0.81)
```

## Testing

1. **Recompile the extension**: `npm run compile` ✅ (Already done)
2. **Press F5** to launch Extension Development Host
3. **Regenerate context** on your project
4. **Check the graph**: You should see much more interconnection and higher confidence scores

## Key Benefits

1. ✅ **Better Confidence Scores**: Jev has more context to make accurate decisions
2. ✅ **Clearer Relationship Types**: "calls" vs "imports" vs "uses" etc.
3. ✅ **Data Flow Visibility**: See how data moves through your application
4. ✅ **Connected Graphs**: Fewer isolated clusters, more interconnected networks
5. ✅ **Runtime Behavior**: Understand actual execution flow, not just static structure

## What to Look For

After regenerating, look for:
- 📈 **Higher confidence scores** (0.7-0.95 range instead of 0.3-0.6)
- 🔗 **More "calls", "uses", "renders"** relationships (not just "imports")
- 🌐 **Connected network** instead of isolated clusters
- 💪 **Stronger central hubs** (e.g., main App, Services, Controllers)

## Next Steps

If you still see isolated clusters:
1. Check if path aliases are used (`@/`, `~/`) - these need separate handling
2. Verify TypeSafe API key is configured
3. Look at the console for any TypeSafe errors
4. Consider adding AST-based function call detection for even deeper analysis
