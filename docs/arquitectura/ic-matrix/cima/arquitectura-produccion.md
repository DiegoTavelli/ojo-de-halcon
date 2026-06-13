# CIMA — Arquitectura de Producción

**Fecha:** 2026-06-12  
**Estado:** DISEÑO — pendiente de implementación post-h37

---

## Decisión arquitectónica central

**CIMA reemplaza M1B de forma limpia, no por renombrado.**

Razones:
1. La detección es diferente en naturaleza (extremos 1h vs FreshGate)
2. El score tiene un componente nuevo (`lhScore`) que M1B no tenía
3. Mantener M1B activo junto a CIMA crearía solapamiento en [52,60)
4. Un archivo nuevo es más legible y auditable que un rename con comentarios

**Lo que desaparece:** `ic-matrix-lupa-m1b.service.ts` (reemplazado por CIMA)  
**Lo que queda:** M1A, FreshGate (como informativo en logs, no bloqueante), S1 4h

---

## Mapa de cambios en el motor

```
scripts/motor/src/ic-matrix/
├── lupa/
│   ├── ic-matrix-lupa.service.ts       ← M1A — sin cambios
│   ├── ic-matrix-lupa-m1b.service.ts   ← DEPRECAR — reemplazar por CIMA
│   └── ic-matrix-lupa-cima.service.ts  ← NUEVO
├── cima/
│   ├── cima-detector.service.ts        ← NUEVO: detecta patrón Cardwell, calcula score
│   └── cima-rsi-memory.service.ts      ← NUEVO: mantiene picos/troughs 1h en memoria
└── ic-matrix.service.ts                ← MODIFICAR: llamar CIMA en lugar de M1B
```

---

## cima-rsi-memory.service.ts

Mantiene en memoria los últimos N picos (SHORT) y troughs (LONG) de RSI 1h por símbolo.
Se actualiza en cada cierre de vela 1h.

```typescript
interface Rsi1hExtreme { ts: number; rsi: number; }

class CimaRsiMemoryService {
  // Un ring buffer de 24 entradas por símbolo × dirección (24h de lookback)
  private peaks:   Map<string, Rsi1hExtreme[]>  // keyed by symbol
  private troughs: Map<string, Rsi1hExtreme[]>

  onCandle1hClosed(symbol: string, rsiHistory: number[], ts: number): void
  // Detecta si la nueva vela es local max (peak) o local min (trough)
  // Requiere mínimo 2 velas previas para detectar el máximo local

  getMostRecentPeak(symbol: string, beforeTs: number, lookbackMs = 16h): Rsi1hExtreme | null
  getMostRecentTrough(symbol: string, beforeTs: number, lookbackMs = 16h): Rsi1hExtreme | null
}
```

**Inicialización:** al arrancar el motor, hacer bootstrap de las últimas 24 velas 1h por símbolo
(mismo patrón que el RsiBufferService — fetch REST al startup, luego WebSocket incremental).

**Persistencia:** los extremos 1h son efímeros — re-seed en cada restart sin problema.
No requieren JSONL ni MongoDB. La ventana de 16h se reconstruye en segundos.

---

## ic-matrix-lupa-cima.service.ts

Réplica exacta de `lupa-cima.ts` del framework de backtesting (sin decoradores NestJS).

```typescript
export interface LupaCimaInput {
  rsiPeak:         number;    // m1Rsi del pico 15m
  direction:       'SHORT' | 'LONG';
  prev1hExtreme:   { rsi: number } | null;  // peak (SHORT) o trough (LONG) previo
  rsi1h:           number;    // RSI 1h al momento del pico
  wickRatio?:      number;
  macdHistSlope4h?: number;
  macdHistSlope1h?: number;
}

export interface LupaCimaResult {
  score:        number;       // 0-11
  capitalRatio: 1.0 | 0.75 | 0.50;
  conviction:   'HIGH' | 'MEDIUM';
  enterOnCima:  boolean;
  isCardwell:   boolean;      // informativo: hay patrón lower high/higher low
  lhMagnitude:  number;       // pp del lower high (0 si no hay patrón)
  breakdown: {
    lhScore:    number;  // 0-3 SHORT / 0-2 LONG
    rsi1hScore: number;
    peakPos:    number;
    wickScore:  number;
    macdScore:  number;
  };
}
```

**Thresholds:**
- score ≥ 7 → enterOnCima=true, capitalRatio=0.75, conviction='HIGH'
- score 5-6 → enterOnCima=true, capitalRatio=0.50, conviction='MEDIUM'
- score < 5 → enterOnCima=false

---

## Cambios en ic-matrix.service.ts

El servicio coordinador llama actualmente a:
1. Scanner señales (threshold 60/40 para M1A, 52/48 para M1B)
2. Si el pico está en [52,60): evaluar M1B Lupa
3. Si Lupa pasa: abrir ventana con capitalRatio correspondiente

**Post-CIMA:**
1. Scanner señales (threshold 62/38 — captura CIMA + M1A)
2. Si m1Rsi ≥ 60: evaluar M1A Lupa (sin cambios)
3. Si m1Rsi en [48,62): evaluar CIMA Lupa con `prev1hExtreme` del CimaRsiMemoryService
4. Si CIMA pasa: abrir ventana con capitalRatio CIMA

**Un pico = un mecanismo** (igual que hoy): M1A tiene precedencia si m1Rsi ≥ 60.

---

## Cambios en ic-matrix.config.ts

Las tablas estadísticas (SL/TP por símbolo) no cambian — CIMA usa el mismo ATR×0.20
y las mismas distancias calculadas. Solo cambia el mecanismo de detección de entrada.

Si en h37 se determina que CIMA tiene SL/TP óptimos distintos a M1B, se agrega
una tabla separada en el config. Por ahora asumir que comparten la tabla M1B
(zona RSI similar → distribución de retornos similar).

---

## Plan de migración

| Paso | Qué | Cuándo |
|---|---|---|
| 1 | Completar h37 (modelo definitivo, exclusiones) | Próxima sesión |
| 2 | Crear `framework/model/lupa-cima.ts` | Próxima sesión |
| 3 | Actualizar `framework/model/detector.ts` (CIMA reemplaza M1B) | Próxima sesión |
| 4 | Crear `cima-rsi-memory.service.ts` en motor | Sesión siguiente |
| 5 | Crear `ic-matrix-lupa-cima.service.ts` en motor | Sesión siguiente |
| 6 | Modificar `ic-matrix.service.ts` — threshold + llamada CIMA | Sesión siguiente |
| 7 | Tests unitarios `lupa-cima.test.ts` | Sesión siguiente |
| 8 | Build + deploy con CIMA en TESTNET primero | Sesión siguiente |
| 9 | Monitorear 48h en testnet → producción | Semana siguiente |

**Rollback:** mantener `ic-matrix-lupa-m1b.service.ts` comentado (no eliminado)
hasta confirmar 100 trades CIMA en producción con resultados consistentes.

---

## Nota sobre FreshGate

FreshGate no se elimina del código — se mantiene como señal informativa en los logs.
Puede reactivarse en el futuro si algún símbolo muestra degradación CIMA
que FreshGate habría prevenido. El análisis h37 determinará si algún símbolo
se beneficia de FreshGate como gate adicional en CIMA.

---

## Relación CIMA ↔ M1A en producción

```
                     Señal RSI 15m detectada
                            │
              ┌─────────────┴──────────────┐
         m1Rsi ≥ 60                  m1Rsi [48,62)
              │                            │
           M1A                          CIMA
      Lupa v3 ≥ 7                  Score ≥ 5/7
      capitalRatio 0.75/1.0        capitalRatio 0.50/0.75
      WR OOS ~88%                  WR OOS 86.7%
```

El IC Matrix con M1A + CIMA cubre dos zonas RSI distintas con dos calibraciones distintas.
No hay solapamiento (M1A es ≥60, CIMA es [48,62)). Pueden activarse simultáneamente
en distintos símbolos sin conflicto.
