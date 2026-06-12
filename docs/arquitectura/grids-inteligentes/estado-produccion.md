# Grids Inteligentes — Estado en Producción (junio 2026)

**Estado:** implementado y corriendo en testnet USDC-M
**Primer grid live:** BNBUSDC — 2026-06-12

Este documento complementa `concepto.md` y `mecanismo-propuesto.md` con lo que
realmente se construyó, los hallazgos durante el primer despliegue, y lo que
queda por validar.

---

## De "propuesto" a "implementado"

El `mecanismo-propuesto.md` describía un sistema de triggers (CHoCH + RSI 4h + funding)
para detectar cuándo cerrar un grid atrapado en tendencia. El sistema que se implementó
tomó un camino diferente y más completo:

**No solo detecta cuándo cerrar — es un sistema autónomo completo:**
- Detecta régimen diario (ADX + CI + SMA50)
- Decide si abrir, mantener, o cerrar sin intervención humana
- Gestiona el pool de capital entre símbolos
- Coloca y cancela órdenes directamente en Binance USDC-M
- Monitorea fills y repone niveles cada 15 minutos
- Gestiona stop dinámico basado en posición real

El detector de régimen (ADX > 25 como señal de tendencia) es el mismo concepto
que en `mecanismo-propuesto.md`, pero integrado en un ciclo completo en lugar de
ser solo un mecanismo de cierre.

---

## Arquitectura real implementada

```
scripts/motor/src/smart-grid/
├── smart-grid.service.ts       ← Coordinador: scan diario, máquina de estados
├── smart-grid.config.ts        ← Símbolos, capitales, parámetros
├── smart-grid.types.ts         ← Tipos: SgSymbolState, SgGridConfig, SgOrderLevel
├── smart-grid-user-logger.ts   ← Logs visuales [SG] con boxes ANSI
├── regime-detector/            ← ADX, CI, SMA50 → régimen diario
├── grid-builder/               ← Construye niveles a partir del régimen
├── grid-executor/              ← API Binance USDC-M: abrir/cerrar/reponer
├── grid-monitor/               ← Monitor 15min: fills, re-anchor, stop
├── state/                      ← Persistencia en grids.json
├── pool/                       ← Pool de capital: allocate/release
└── MODELO.md                   ← Documentación técnica detallada
```

**Estado persistido** (`scripts/data/smart-grid/grids.json`):
Cada símbolo guarda su estado completo: config del grid, niveles con orderIds,
PnL acumulado, round trips, stop activo, fills sin pareja para cross-window pairing.

---

## Hallazgos críticos del primer despliegue (2026-06-12)

### 1. USDC-M requiere One-way mode

En Hedge Mode, las órdenes SELL pre-colocadas del grid se interpretan como
reduce-only (error **-2022**). No hay posición LONG abierta al momento de colocarlas.
Solución: cambiar USDC-M a Posición Unilateral. **No afecta USDT-M / IC Matrix.**

El grid en one-way mode es bidireccional: SELL arriba puede abrir SHORT si el precio
sube sin haber llenado BUYs primero. Esto es correcto — el profit es simétrico en
ambas direcciones (mismo spread capturado).

### 2. Tick size y notional mínimo

Binance requiere que los precios estén alineados al tick size del símbolo (error **-1111**,
**-4014**). Se implementó caché de tick size desde `exchangeInfo`.

Binance exige notional ≥ $5 por orden. Con capital pequeño ($6-7) y muchos niveles
(ATR alto → más de 4 niveles por lado), el notional por nivel cae por debajo del
mínimo. FILUSDT falla sistemáticamente con $6 capital (~9 niveles por lado → $1.33/nivel).

### 3. Stop dinámico — bug de diseño corregido

El stop originalmente leía el flag `filled` de los niveles locales, que nunca se
actualizaba. **Fix:** el stop consulta directamente `/fapi/v2/positionRisk` y usa
la posición real de Binance. Más robusto y correcto ante reinicios del motor.

### 4. checkFills — bug de ventana temporal corregido

El algoritmo original pareaba fills dentro del mismo batch de 15 minutos. Si BUY y
SELL de un mismo par se llenaban en ciclos diferentes (común en mercados lentos),
el round trip no se detectaba y el nivel no se reponía.

**Fix:** fills sin pareja se persisten en `unpairedFills` en el estado y se cruzan
con los fills del siguiente ciclo. Fills con más de 7 días se descartan.

### 5. Símbolos sin contrato USDC-M

ATOMUSDT no tiene perpetuo USDC-M en Binance. Se implementó `symbolExists()` que
valida antes de allocar capital. ATOMUSDT deshabilitado en config.

---

## Diferencias respecto al mecanismo propuesto original

| Aspecto | Propuesto | Implementado |
|---|---|---|
| Trigger de cierre | CHoCH 4h + RSI + funding | Cambio de régimen ADX/CI |
| CHoCH | Señal primaria obligatoria | No implementado |
| Funding como confirmación | Sí (2 sesiones) | No implementado |
| Modo de operación | Alerta → trader decide | Autónomo completo |
| Gestión de capital | No definida | Pool con allocate/release |
| Stop loss | LIMIT + ajuste manual | STOP_MARKET automático con trailing |
| Re-anchor | No contemplado | Automático a los 2 días de floor |

El CHoCH como detector temprano sigue siendo una idea válida pero no se implementó.
El régimen ADX/CI es suficiente para la primera versión y está validado en backtesting.

---

## Lo que falta validar en producción

### Flujos críticos — nunca corrieron con fill real

**checkFills + replenishLevel:**
- Se activan cuando BNB toca un nivel (~592 o ~616 desde apertura de jun-12)
- Validar: ¿el pairing detecta el fill correctamente?
- Validar: ¿replenish coloca ambas órdenes sin error en one-way mode?
- Validar: ¿el estado `unpairedFills` funciona ante fill cross-window?

**Stop dinámico:**
- Se activa cuando hay posición LONG abierta (primer BUY fill)
- Validar: ¿`getPosition()` retorna correctamente desde Binance?
- Validar: ¿`setDynamicStop()` coloca STOP_MARKET con `closePosition:true`?
- Validar: ¿el trailing up funciona en el segundo ciclo de 15min?

**Re-anchor:**
- Se activa si BNB toca ~$652 (upper) o ~$540 (lower) — poco probable a corto plazo
- Validar: ¿`closeGrid()` cancela todas las órdenes correctamente?
- Validar: ¿el estado pasa a NEUTRAL_WAITING y vuelve a NEUTRAL_ACTIVE tras 2 días?

**Daily scan 00:05 ART:**
- Primera ejecución real: la noche del 2026-06-12
- Validar: ¿detecta correctamente el régimen con vela diaria completa?
- Validar: ¿BNB (ya NEUTRAL_ACTIVE) recibe HOLD correctamente?
- Validar: ¿algún otro símbolo abre con régimen correcto?

### Dudas de diseño abiertas

**SELL orders abriendo SHORTs:**
En one-way mode, las 4 SELL pre-colocadas arriba del centro pueden abrir SHORTs si
el precio sube antes de que se llene cualquier BUY. En producción con capital grande
habría que evaluar si colocar SELLs dinámicamente solo después de que un BUY haya
llenado (reduce la exposición pero complica el executor).

**FILUSDT y símbolos con notional bajo:**
FIL intenta abrir en cada scan diario y falla. Es inofensivo pero genera ruido en logs.
Opciones: (a) deshabilitarlo en config, (b) aumentar capitalUSD cuando el pool crezca,
(c) agregar pre-check de notional mínimo antes de allocar.

**Reconciliación al reiniciar el motor:**
Si el motor se cae con un grid activo, al reiniciar lee el estado desde grids.json.
Los orderIds persisten. Pero si Binance canceló alguna orden durante la caída
(por expiración u otro motivo), el estado local no lo refleja. No hay reconciliación
automática contra Binance al startup.

---

## Próximos pasos sugeridos (post-validación testnet)

1. **Escalar pool** a $500 cuando Tier 1+2 estén validados en testnet
2. **Capitalizar FIL** con ≥$23 para que el notional pase el mínimo
3. **Reconciliación en startup:** comparar orderIds del estado con open orders reales
4. **SELLs dinámicos post-BUY-fill:** evaluar si es necesario en producción real
5. **CHoCH como confirmación adicional de re-anchor:** mejorar la detección de salida de rango
