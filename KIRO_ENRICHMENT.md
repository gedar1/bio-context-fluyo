# Enriquecimiento controlado con Kiro

1. Ejecuta `Fluyo: Generate Project Context` o `Fluyo: Update Project Context`.
2. Ejecuta `Fluyo: Copy Enrich Prompt to Clipboard` y pega el contenido en Kiro.
3. Guarda la respuesta de Kiro en `fluyo/context/_enrich.response.toon` (o en el directorio configurado por `fluyo-context.outputDirectory`).
4. Ejecuta `Fluyo: Apply Enrich Response`.

Kiro nunca debe escribir directamente las facetas. El comando de aplicación valida la respuesta completa antes de escribir y reconstruye `index.toon`. Una respuesta inválida no modifica las facetas ni el índice.

## Contrato de `_enrich.response.toon`

La respuesta contiene uno o más bloques TOON de facetas existentes, normalmente dentro de un bloque ` ```toon `. Cada bloque debe conservar exactamente el nombre, las columnas, el orden y todas las filas de la faceta incluida. La identidad de una fila es `Name` (o `RouteId` si no existe `Name`) junto con `File`. No se permiten filas nuevas, eliminadas, duplicadas o identidades cambiadas.

Solo puede cambiar el valor de `Purpose`. `Description`, `Params`, `Returns`, `DomainConcept`, `BusinessRule`, `Provenance` y cualquier otra columna están protegidas. Las facetas no incluidas no se modifican. Las tablas desconocidas, duplicadas, con sintaxis TOON inválida o con anchura de fila incorrecta se rechazan.

Respuesta válida:

```toon
--- react_components
Name | File | Purpose
UserCard | src/UserCard.tsx | Muestra la tarjeta de usuario.
```

Respuesta inválida porque cambia una columna protegida o agrega una fila:

```toon
--- react_components
Name | File | Description | Purpose
UserCard | src/UserCard.tsx | texto cambiado | Muestra la tarjeta.
NewCard | src/NewCard.tsx | - | Nueva tarjeta.
```

El comando `Fluyo: Copy Context to Clipboard` mantiene su comportamiento y sigue copiando únicamente `index.toon`.
