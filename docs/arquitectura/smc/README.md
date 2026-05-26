# Arquitectura SMC — Smart Money Concepts en Colibrí

> Carpeta creada: 2026-05-25
> Estado: investigación activa — base para desarrollo futuro

Esta carpeta concentra todo el conocimiento acumulado sobre SMC aplicado al sistema.
Es la referencia antes de escribir cualquier línea de código relacionada con estructura de mercado.

---

## Archivos

| Archivo | Contenido |
|---|---|
| `glosario.md` | Léxico completo de conceptos SMC con definiciones exactas y aplicación al bot |
| `filtros-tendencia-mtf.md` | Investigación y diseño de filtros multi-timeframe — qué construir y por qué |
| `evidencia-produccion.md` | Casos reales del sistema donde SMC explica el resultado — base empírica |

---

## Contexto del sistema actual

### Lo que ya existe en el motor

```
SmcService (src/smc/smc.service.ts)
  └── getSmc({ symbol, interval }) → SmcResult
       ├── swingBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL'   ← macro, pivots grandes
       ├── internalBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' ← micro, pivots internos
       └── recentStructure: SmcStructureEvent[]             ← últimos 10 BOS/CHoCH

SmcEngine (src/smc/smc-engine.ts)
  └── Calcula pivots por lookback, detecta HH/HL/LL/LH
  └── Produce BOS (Break of Structure) y CHoCH (Change of Character)
  └── Cache TTL: 10min para 1h, proporcional para otros intervalos
```

### Lo que está activo como filtro (2026-05-25)

```
ColibriService.onSignal() — step 3.6:
  smc1hBias = SmcService.getSmc({ symbol, interval: '1h' }).swingBias
  → avax.filter.ts: SHORT + smc1hBias BULLISH → score -2
  → link.filter.ts: SHORT + smc1hBias BULLISH → score -1
```

### Lo que falta (roadmap)

Ver `filtros-tendencia-mtf.md` → sección "Próximos pasos".

---

## Regla de trabajo en esta carpeta

**Antes de implementar cualquier feature SMC nueva:**
1. El concepto tiene que estar definido en `glosario.md`
2. La lógica tiene que estar justificada en `filtros-tendencia-mtf.md`
3. La evidencia empírica tiene que estar en `evidencia-produccion.md`

Código sin documentación previa en esta carpeta = parche.
Documentación actualizada = sistema que crece con raíces.
