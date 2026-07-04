# Backtesting Matrix — Planificación y diseño

## Qué hay en esta carpeta

Documentación de diseño y planificación del sistema de backtesting IC Matrix.
Complementa el código en `scripts/backtesting-matrix/`.

---

## Documentos activos

| Archivo | Contenido | Estado |
|---|---|---|
| [arquitectura-del-framework.md](./arquitectura-del-framework.md) | Mapa completo de todos los archivos del framework — rol, estado, dependencias | **Mantener actualizado al tocar código** |

---

## Mesas de trabajo (en carpeta padre)

Los archivos de mesa viven en `docs/backtesting-matrix/` directamente:

| Archivo | Contenido |
|---|---|
| [MESA-DE-TRABAJO-2026-06-30.md](../MESA-DE-TRABAJO-2026-06-30.md) | Mesa principal — secciones 1-40 + h98-h110 |
| [MESA-S2-FS1H.md](../MESA-S2-FS1H.md) | Continuación — secciones 41-50: Sistema ONDA (S2 FS 1h) |

---

## Convención para nuevas mesas

- Una mesa por tema mayor (no por fecha)
- Secciones numeradas consecutivamente a través de archivos
- La sección más reciente = el estado actual del diseño
- No duplicar contenido entre mesas — referenciar con link

---

## Regla de actualización del mapa de arquitectura

**Cuándo actualizar `arquitectura-del-framework.md`:**
- Al agregar un archivo nuevo al framework
- Al cambiar el estado de un módulo (de PENDIENTE a ACTIVO, o de ACTIVO a LEGACY)
- Al integrar un módulo existente en un test nuevo
- Al detectar que un módulo está efectivamente sin uso

El mapa es la fuente de verdad sobre qué existe. Antes de implementar algo nuevo,
consultarlo para evitar duplicar código que ya existe.
