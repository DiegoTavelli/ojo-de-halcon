# Gestión de Capital — Pilar 2

> Documento vivo. Actualizar cuando cambia el capital base o los resultados de backtest.
> Versión inicial: abril 2026. Capital base: $500 USDT.

---

## El principio que lo organiza todo

Hay dos números que suelen confundirse:

| Concepto | Qué es | Ejemplo |
|---|---|---|
| **Margen** | Capital que Binance retiene como colateral | $143 |
| **Riesgo real** | Lo que perdés si el SL dispara | $15 |

Con isolated margin el margen es el techo de pérdida (si el trade no tiene SL). Pero si el SL funciona — y el sistema lo garantiza vía AlgoOrder API — el riesgo real es mucho menor que el margen.

**La fórmula que usamos para definir el tamaño de cada trade:**

$$\text{margen} = \frac{\text{riesgo\_objetivo}}{\text{apalancamiento} \times \text{\%\_SL}}$$

Se define primero cuánto se acepta perder → se calcula el margen necesario.
Jamás al revés ("voy con $100 a ver qué pasa").

---

## Control de capital en vivo — `scripts/motor/data/capital-state.json`

Archivo JSON local que actúa de ledger entre sesiones. Claude lo lee al inicio y antes de cada entrada.

```json
{
  "fund_target_usdt": 500,
  "last_updated": "YYYY-MM-DD",
  "operations": [
    {
      "symbol": "XXXUSDT",
      "model": "mantis | smcbb | colibri | odh",
      "direction": "SHORT | LONG",
      "margin_usdt": 37.57,
      "opened": "YYYY-MM-DD",
      "entry_avg": 0.0000,
      "tp": 0.0000,
      "note": "texto libre"
    }
  ]
}
```

**Protocolo de lectura al inicio de sesión:**

```
BinanceCustomFuturesAccount → balance_total, unrealized_pnl
leer data/capital-state.json → operations[]

margin_en_uso   = sum(op.margin_usdt for op in operations)
disponible_real = balance_total - margin_en_uso
surplus         = max(0, balance_total - fund_target_usdt)

Mostrar:
  Balance real:    $551.22
  Target fondo:    $500.00
  Margen en uso:   $37.57  → TAGUSDT (mantis)
  Disponible real: $513.65
  Surplus:         $51.22 → enviar a spot cuando cierre posición abierta
```

**Pre-trade check — antes de cualquier entrada:**

```
¿margin_necesario ≤ disponible_real?         → si no: veto
¿Hay op abierta en ese símbolo?              → si sí: veto (no doblar)
¿Qué tier permite el disponible_real?
  > $286 disponible → hasta Tier C
  $114–$286         → hasta Tier B
  < $114            → Tier A solamente
  < $50             → no operar
```

**Protocolo de actualización:**
- Al abrir posición: agregar entrada en `operations[]`
- Al cerrar posición: eliminar la entrada + registrar PnL en nota
- Siempre actualizar `last_updated`

---

## Capital base y buffer de ganancias

```
┌─────────────────────────────────────────────────────┐
│  CAPITAL OPERATIVO: $500 USDT (fijo — base)         │
│  → Fuente de margen para todos los trades           │
│  → No se toca para reinvertir sin decisión explícita│
│  → No acumula trades hasta vaciarse — ver límites   │
├─────────────────────────────────────────────────────┤
│  BUFFER DE GANANCIAS: $0 inicial                    │
│  → Toda ganancia realizada va aquí                  │
│  → No se usa para nuevas operaciones de forma       │
│    automática — requiere decisión consciente        │
│  → A $100 acumulados → decisión: ¿reinvertir?       │
└─────────────────────────────────────────────────────┘
```

**¿Por qué separados?** Porque mezclarlos produce el error clásico: ganar $80 en buenas semanas y perder $70 en una mala porque "el capital creció y aposté más fuerte". El buffer separado hace visible el crecimiento real y protege el capital operativo.

**Trigger de reinversión (opcional, requiere decisión explícita):**
- Buffer acumula $100 → opción A: inyectar $50 al capital base (queda en $550), dejar $50 en buffer
- Buffer acumula $100 → opción B: mantener todo en buffer, usar para un solo trade de tamaño excepcional
- Sin regla automática — es una decisión de sesión

---

## Presupuesto diario de riesgo

**Límite: 7% del capital base = $35/día**

Este límite es la principal protección contra las rachas negativas. Con WR 54.5% validado y Half-Kelly a ~$66, el $35 diario nos deja 1.9× por debajo del Half-Kelly conservador: podemos operar con dos trades de Tier B/C en un día bueno sin salir de la zona segura.

```
Ejemplo día con dos setups buenos:
  Trade 1: Tier B, $20 riesgo → queda $15
  Trade 2: Tier A, $12 riesgo → queda $3  (se para)
  Peor caso: -$32 en el día = 6.4% del capital

Ejemplo día con un setup excelente:
  Trade 1: Tier Máximo, $35 riesgo → presupuesto completo
  No más trades ese día — ya usamos el techo
  Peor caso: -$35 = 7% del capital

Ejemplo día con señales falsas (3 SL consecutivos):
  Sin límite: -$60+ fácilmente
  Con límite $35: Trade 1 -$12, Trade 2 -$20 → stop (quedan $3)
  → Máximo daño: -$32, no -$60
```

**Reset:** el presupuesto se resetea cada día calendario (medianoche UTC-3).

**Ajuste al crecer el capital:** el 7% crece con el capital base. A $600 base → $42/día. No es un número fijo.

---

## Ojo de Halcón — Sizing por convicción

El sistema de scoring (SHORT mínimo 8, LONG mínimo 10) ya ordena la calidad del setup. La gestión de capital extiende eso al tamaño de la posición.

### Tabla de sizing (SL 1.5%, leverage 7x)

| Score | Tier | Riesgo objetivo | Margen | Notional | % del capital |
|---|---|---|---|---|---|
| 8–9 | **Mínimo viable** | $12 | ~$114 | ~$800 | 2.4% |
| 10–11 | **Buena señal** | $20 | ~$190 | ~$1,333 | 4.0% |
| 12+ | **Alta convicción** | $30 | ~$286 | ~$2,000 | 6.0% |
| 12+ contexto excepcional | **Máximo** | $35 | ~$333 | ~$2,333 | 7.0% |

> **Cómo se leen estos números:**
> Tier Alta convicción ($286 margen, SL 1.5%) pierde $30 si el SL dispara = 6% del capital base.
> Tier Mínimo viable ($114 margen) pierde $12 = 2.4% del capital base.
> Con isolated margin, el margen nunca se excede aunque el precio se vaya sin SL.
> El Tier Máximo ($35 riesgo) solo aplica si el presupuesto diario está completo (≥ $30 disponibles).

**Fórmula rápida para SL distinto al 1.5% estándar:**
```
margen = riesgo_obj / (7 × sl_pct)

Ejemplos:
  SL 1.0% → Tier A $76/0.015×0.01 = $51 margen
  SL 2.0% → Tier A $76/0.015×0.02 = $101 margen
  (O más fácil: margen = riesgo_obj / leverage / sl_pct)
```

### ¿Cuándo usar cada tier?

**Tier A — Score 8-9:**
- Setup técnico cumple el mínimo pero sin contexto macro alineado al 100%
- Un criterio fuerte presente (RSI extremo O CHoCH O OB claro, no todos juntos)
- BTC 4h neutral (no en contra, no en favor claro)
- Primera señal del día — sin contexto de cuántas más pueden venir

**Tier B — Score 10-11:**
- Setup técnico + confirmación macro (BTC 4h alineado)
- Dos criterios fuertes: OB + CHoCH, o RSI + volumen, o pump + funding
- Contexto de sesión conocido: lateralización confirmada, sin eventos macro próximos

**Tier C — Score 12+:**
- Todo alineado: estructura clara, RSI extremo, volumen confirma agotamiento, BTC macro sin contradicción, funding que refuerza la dirección
- SOLO si el presupuesto diario tiene ≥ $25 disponibles
- SOLO si no hay trade abierto en ese símbolo
- Rareza esperada: 1-2 veces por semana, no todos los días

**Tier Máximo — Score 12+ contexto excepcional:**
- Pump >20% en 24h con RSI >80, funding positivo fuerte, volumen claramente cayendo en el pico
- BTC 4h sin contradicción (no en tendencia alcista fuerte)
- Presupuesto diario completo (≥ $30 disponibles) — primer trade del día
- No más de una vez por semana — si ya se usó el Tier C en la semana, este queda vetado

### Validación con Half-Kelly

Datos de backtest validados (SMC+BB, SOLUSDT, 18/4/25–28/4/26):
- Config 1: 101 trades, WR 49.5%, +$1,010 → Half-Kelly: $60 de riesgo por trade
- Config 2: 99 trades, WR 54.5%, +$3,491 → Half-Kelly: $66 de riesgo por trade

Cálculo con WR 54.5%, R:R 2:1 (config más fuerte):

$$f^* = \frac{2 \times 0.545 - 0.455}{2} = \frac{0.635}{2} = 31.75\%$$

Half-Kelly: **15.9% del capital = $79.5 de riesgo por trade**

Con descuento de live trading (WR real estimado ~51% por slippage y señales movidas):

$$f^* = \frac{2 \times 0.51 - 0.49}{2} = 26.5\% \rightarrow \text{Half-Kelly} \approx \$66$$

Nuestro Tier Máximo ($35) es 1.9× más conservador que el Half-Kelly ajustado. Margen de seguridad sólido: podemos operar con confianza en los tiers definidos sin forzar el sistema.

---

## Colibrí — Sizing fijo con límite de frecuencia

Colibrí opera diferente: el edge es la frecuencia alta de setups en lateralización, no el tamaño de cada trade. Apostar fuerte en cada trade de Colibrí destruye la ventaja porque el WR no justifica R:R altos.

```
Capital por trade:  $20 USDT (margen fijo)
Leverage:           10x
SL:                 0.5%
Riesgo real:        $20 × 10 × 0.005 = $1.00 por trade
Máx trades/sesión:  5
Riesgo máx sesión:  $5 (dentro del presupuesto diario de $20)
```

**¿Por qué no escalar Colibrí por convicción?** Porque la naturaleza del scalping en lateralización tiene muchos "falsos positivos" técnicamente válidos. El filtro de calidad ya está en las condiciones de entrada (9 criterios RSI+volumen+funding). Escalar el tamaño añadiría riesgo sin información adicional real.

**Colibrí + OdH en el mismo día:**
- Si Colibrí usó $5 del presupuesto, quedan $15 para OdH
- Si OdH usa sus $8 mínimos, quedan $7 — no alcanza para Tier A completo
- En ese caso: opción A) no hacer el segundo trade / opción B) reducir tamaño OdH a ~$50 margen ($5 riesgo)
- Regla: el presupuesto diario **suma** ambas estrategias — no hay presupuesto separado por estrategia

---

## Análisis de contexto al inicio del día

Antes de la primera operación, leer el mercado para saber cuántas entradas limpias pueden aparecer:

### Tipos de día y su impacto en sizing

**Día tranquilo** (BTC ±0.3% en las primeras 2h, bajo volumen):
- Mejor contexto para Colibrí
- OdH puede tener 1-2 setups si hay pump en altcoin
- Sizing normal según tiers

**Día lateral con volumen** (BTC plano pero altcoins activas):
- Contexto ideal para OdH (pumps sin dirección macro)
- Usar tiers completos — si hay setup Tier C, aprovechar
- Colibrí también aplica en pares que mantienen rango

**Día tendencial** (BTC ±1%+ sostenido, dirección clara):
- OdH difícil: las correcciones de pump pueden ser trampas en tendencia
- Colibrí vetado: la lateralización se rompe en tendencia
- Sizing: máximo Tier A, ser conservador, veto si BTC 4h extremo

**Día pre-evento macro** (FOMC, CPI en las próximas 4h):
- 0 trades. Sin excepción.
- El riesgo asimétrico de volatilidad del evento invalida cualquier setup

**Día post-evento** (después del spike de volatilidad):
- Esperar 2 velas 1h de calma antes de considerar setup
- Sizing reducido: máximo Tier A independientemente del score

### Checklist de apertura de sesión

```
□ BTC últimas 2h: movimiento < 1%?  →  Sí: contexto normal / No: modo cauteloso
□ Eventos macro hoy (FOMC, CPI)?    →  Sí: 0 trades / No: continuar
□ Presupuesto diario disponible     →  $XX de $20
□ Trades abiertos en producción     →  N (si N>0, no abrir otro trade en el mismo símbolo)
□ ¿Qué tier máximo es razonable hoy basado en contexto?
```

---

## Crecimiento sostenible — proyección conservadora

Con los datos de backtest validados (config 2: 99 trades, WR 54.5%, +$3,491 bruto, $500 × 7x × ~12 meses):

```
Promedio mensual bruto: ~$291/mes (config 2, backtest)
Promedio mensual esperado en producción (descuento 30%): ~$200/mes
% sobre capital operativo esperado: ~40%/mes

⚠️ La diferencia bruto/producción es real:
   Backtest ejecuta perfectamente en cada vela
   Live: slippage, señales que llegan tarde, días que se skipean
   Proyectar con 30-40% de descuento sobre backtest es estándar prudente

Proyección conservadora (descuento 40%, sin reinversión):
  Mes 3:  $500 base + ~$520 buffer  (≈ 34% mensual sobre base)
  Mes 6:  $500 base + ~$1,040 buffer
  Mes 12: $500 base + ~$2,080 buffer

Con reinversión en mes 3 (+$200 al base → $700):
  Los tiers escalan proporcionalmente con el capital:
  Tier Máximo: $333 × (700/500) = $466 margen
  El edge no cambia — solo el tamaño absoluto de cada trade
```

**La palanca más poderosa no es el leverage — es la consistencia.** Un mes con 8 trades bien ejecutados al Tier correcto supera a un mes con 2 trades grandes y 4 forzados.

---

## Aprendizajes a incorporar (actualizar)

| Fecha | Lección |
|---|---|
| 2026-04 | Primer framework definido — sizing basado en riesgo objetivo, no en margen intuitivo |
| 2026-04 | Colibrí: mantener $20/trade fijo — la frecuencia es el edge, no el tamaño |
| 2026-04 | Ojo de Halcón: presupuesto diario $35 (7%) basado en WR 54.5% y Half-Kelly ~$66 |
| 2026-04 | Tiers ajustados a $12/$20/$30/$35 — 1.9× conservador vs Half-Kelly, con margen para crecer |

---

## Referencia rápida — tabla de consulta diaria

```
PRESUPUESTO HOY: $______ / $35

OJO DE HALCÓN (SL 1.5%, 7x):
  Score 8-9   → margen $114  riesgo $12
  Score 10-11 → margen $190  riesgo $20
  Score 12+   → margen $286  riesgo $30  (presupuesto ≥ $25)
  Score 12+ excepcional → margen $333  riesgo $35  (presupuesto completo, 1x/semana)

  Margen si SL diferente: riesgo_obj / (7 × sl_pct)

COLIBRÍ (SL 0.5%, 10x):
  Siempre margen $20 → riesgo $1/trade → máx 5 trades/sesión

REGLA DE CIERRE DEL DÍA:
  Pérdida acumulada ≥ $35 → stop. Sin excepciones.
  Dos SL consecutivos → pausa mínima 30min antes del siguiente trade.
```
