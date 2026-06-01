# M3 — Worker Corto en Señal LPSY

> Propuesta de mejora — 2026-06-01
> Motivación: M3 entra en PULLBACK_FOUND cuando el RSI todavía está cayendo.
> Un worker corto confirma que en el momento exacto de entrada hay "no demand" real.

---

## El problema actual

M3 (LPSY) entra cuando 3/3 ejes VSA confirman "no demand" en las últimas velas cerradas:

```
peak1 detectado → RSI cae (PULLBACK_FOUND) → últimas 2-3 velas cerradas muestran LPSY
→ 3/3 ejes: vol < 0.70x + NTI < -0.15 + CLV < -0.20 + OB < 0.65
→ PASS → ejecutar
```

**El gap de timing:**

Los 3 ejes VSA evalúan **velas ya cerradas** — lo que pasó en los últimos 30-45 minutos.
Pero la entrada se ejecuta en la **vela actual en formación**, que puede ser completamente
diferente a las velas que dispararon la señal LPSY.

Ejemplo observado en NEAR SHORT (2026-06-01):
```
LPSY evaluando:   vol=1.28x (eje vol FALLA)   nti=-0.09 (débil)   clv=-0.44 ✓   ob_avg=1.21 ✗
                  → 1/3 ejes confirmados → no entra (correcto)

Pero si hubiera confirmado con 3/3 en el tick anterior,
la vela de entrada puede tener:
  vol=1.8x (volumen alto — compradores activos)
  ob=1.4  (más bids que asks — libro comprador)
  → la señal LPSY es real pero el momento de ejecución no
```

M3 entra en la mejor vela que encontró en el pasado, no en la vela actual.

---

## La raíz del problema

El LPSY de Wyckoff describe un patrón de **varias velas** donde el precio no puede
rebotar de vuelta al rango de distribución. La señal es multi-vela por naturaleza.

Pero la **ejecución** ocurre en una vela concreta. Esa vela tiene sus propios
indicadores (OB, vol, CLV) que pueden confirmar o contradecir el LPSY detectado.

Actualmente no hay ningún chequeo de la vela de ejecución en M3. En M1 existe el
`evaluateFreshCandle()` que hace exactamente eso. En M2 existe el Worker completo.
M3 no tiene ninguno de los dos.

---

## La propuesta

**Agregar un Worker corto (Mini-Worker) que valide la vela de ejecución en M3.**

```
ANTES:
LPSY 3/3 → PASS → ejecutar en vela actual (sin verificación)

PROPUESTA:
LPSY 3/3 → Mini-Worker (2 snapshots, minutos 3-8 de la vela actual) → ejecutar
                │
                └─ Si no confirma en minutos 3-8 → EXPIRED → re-evaluar próxima vela
```

El Mini-Worker en M3 no es el Worker completo de M2 (4 snapshots, minutos 5-12).
Es una versión corta: 2 snapshots en 40 segundos (2 × 20s), validando:

```
Condición M3 mínima para ejecutar:
  OB < 0.65        (libro vendedor — confirma no demand actual)
  CLV < -0.10      (vela cierra en mitad baja — sellers ganando)
  vol ≤ 1.0x       (volumen no explosivo — no hay compradores activos)
```

Si 1/2 snapshots confirman con score ≥ 2 → ejecutar.
Si no confirman → EXPIRED → la señal LPSY queda viva (PULLBACK_FOUND sigue activo).

---

## Por qué 2 snapshots y no 4

M3 entra en PULLBACK_FOUND — el RSI todavía está cayendo, no hay peak2.
El riesgo principal no es que el rebote sea falso (ese es el riesgo de M2) sino que
la vela de ejecución tenga compradores activos que deshagan la posición inmediatamente.

2 snapshots en 40 segundos son suficientes para detectar:
- OB explosivo (compradores masivos en el libro) → no entrar
- vol >> baseline (vela de capitulación o squeeze) → no entrar
- CLV positivo (vela cerrando en la mitad alta) → no entrar

No necesitamos esperar al minuto 10 para detectar estas señales. Con 40 segundos es suficiente.

---

## Diferencia estructural con el Worker de M2

| | Worker M2 | Mini-Worker M3 |
|---|---|---|
| **Timing** | Minutos 5-12 de la vela de peak2 | Minutos 3-8 de la vela actual |
| **Snapshots** | 4 (cada 20s) | 2 (cada 20s) |
| **Confirmaciones** | 2/4 (estándar) | 1/2 |
| **Pregunta que responde** | "¿Falló el rebote en el techo?" | "¿Hay demanda ahora mismo?" |
| **Si expira sin confirmar** | Vuelve a esperar CONFIRMED RSI | Vuelve a esperar LPSY nuevo tick |
| **Datos clave** | OB + CLV + volPace + bodyDir | OB + CLV + vol básico |

M2 necesita confirmar la estructura de distribución (4+ minutos).
M3 necesita confirmar que el momento actual no tiene compradores (40 segundos).

---

## Relación con el pivot en M3

En M3, el pivot en el log representa el mínimo RSI entre peak1 y el momento actual.
No es un nivel de entrada — es un contexto de cuán profundo fue el pullback.

**El pivot en M3 responde a una pregunta diferente que en M2:**
- M2: el pivot es el nivel que el RSI debe romper para confirmar el failure swing
- M3: el pivot es el punto bajo del pullback antes de que las velas LPSY empezaran

Para M3, lo relevante del pivot es:
- **Distancia peak1 → pivot**: si es > 15pts → Gate B lo veta (caída directa, no LPSY)
- **¿El pivot cruzó bajo 50?**: si cruzó → señal más débil (momentum se reseteó)
- **peak1CandlesAgo**: cuántas velas desde peak1 → Gate D (staleness > 8v → 3/3 ejes)

El Mini-Worker no usa el pivot como referencia — confirma el momento actual, independientemente
de dónde esté el pivot.

---

## Condiciones donde el Mini-Worker NO aplica

```
A. LPSY con peak1CandlesAgo ≤ 2 (peak1 muy reciente, vela LPSY = la misma que peak1)
   → el RSI todavía está en caída libre desde el techo → entrar sin worker

B. LPSY con obSustained ≥ 5/8 ticks (OB bajista sostenido en los últimos 8 minutos)
   → el libro ya confirmó la dirección sostenidamente → 1 check es suficiente

C. rsiDropFromPeak1 > 10pts + lpsyResult.vsaAxesCount = 3
   → caída profunda + 3 ejes → señal sólida, el Mini-Worker podría matar buenas entradas
   → considerar entrar directamente (a definir con datos)
```

---

## Lo que M1 hace bien y M3 puede aprender

M1 directo (sin worker) funciona porque:
1. Peak1 fue fuerte (vol + OB + CLV confirmaron en el techo)
2. `evaluateFreshCandle()` valida la vela trigger antes de entrar
3. La señal es inmediata — el precio recién bajó del techo

M3 tiene el equivalente a puntos 1 y 2 pero falta el 3:
- Peak1 quality evaluator ✓ (determina 2/3 vs 3/3 ejes en LPSY)
- VSA en velas cerradas ✓ (el LPSY evalúa las últimas velas)
- Validación de la vela de ejecución ✗ (esto es lo que agrega el Mini-Worker)

El Mini-Worker llena el mismo gap que `evaluateFreshCandle()` llena en M1 — solo que
en lugar de ser un evaluador estático, son 2 snapshots para capturar el OB live.

---

## Certezas y dudas

### Certezas
- **Los ejes LPSY evalúan el pasado, no el presente** — OB+CLV de velas cerradas no refleja
  el libro y la vela actual. Esta brecha es real y observable.
- **OB live en la vela de ejecución es el indicador más inmediato disponible** — si el libro
  tiene el doble de bids que asks cuando queremos shortear, hay demanda real en ese momento.
- **2 snapshots en 40s detectan condiciones extremas** — un squeeze de compradores,
  un volumen anómalo, un OB dominante: todos son visibles en 40 segundos.
- **La arquitectura ya soporta workers cortos** — FormingCandleWorker acepta parámetros
  de `confirmThreshold` y `minMinutes` dinámicos. Reusar la infraestructura.

### Dudas a validar con literatura
- **¿La validación intra-vela de OB/CLV mejora el WR del LPSY?**
  El LPSY de Wyckoff es un patrón multi-vela. No encontramos estudios que lo combinen
  con confirmación intra-vela de OB. La hipótesis es razonable pero no está validada.
- **¿2 snapshots (40s) son suficientes para detectar condiciones adversas?**
  Puede ser que 40 segundos no capturen la dinámica completa de la vela. Si el vol
  comienza a escalar después del minuto 1, los 2 snapshots iniciales no lo ven.
  Alternativa: 3 snapshots (60s) en minutos 2-5.
- **¿Cuándo NO usar el Mini-Worker?** Las condiciones de excepción (A, B, C) son hipótesis.
  Puede que con datos reales el Mini-Worker siempre mejore el WR o que siempre lo empeore
  en ciertas condiciones. No tenemos la evidencia todavía.
- **¿El Mini-Worker "mata" señales válidas de M3?** Si el RSI está cayendo en una vela
  roja limpia, la OB puede no ser bajista aún (tarda en actualizarse). El Mini-Worker
  podría expirar sin confirmar en señales estructuralmente válidas.

---

## Qué trackear para calibrar

Una vez implementado, registrar en cada M3 trade:

| Campo | Por qué |
|---|---|
| `miniworker_score` | Score del snapshot en el momento de ejecución |
| `ob_at_execution` | OB en el momento de entrar |
| `clv_at_execution` | CLV de la vela de ejecución |
| `vol_at_execution` | Ratio de volumen en la vela de ejecución |
| `peak1CandlesAgo` | Antigüedad del peak1 al momento de M3 |
| `result` | TP/SL/timeout |

Con 15+ trades M3: correlacionar `ob_at_execution` con `result`.
Si ob > 0.80 (libro comprador) → SL_HIT en mayoría → el Mini-Worker lo habría bloqueado.
Si ob < 0.65 → TP en mayoría → el Mini-Worker habría dejado pasar correctamente.

---

## Impacto en el flujo actual

El cambio es en `rsi-pattern.filter.ts` bloque LPSY + `colibri.service.ts`:

```typescript
// En rsi-pattern.filter.ts — cuando lpsyResult.confirmed === true
// En lugar de retornar PASS directo:
return {
  pass: true,
  tag: 'PASS',
  meta: {
    mechanismTag: 'M3',
    workerMinConfirmations: 1,      // Mini-Worker: 1/2 snapshots
    snapshotConfirmScore: 2,        // score ≥ 2 por snapshot
    minMinutes: 3,                  // empezar desde minuto 3
    maxMinutes: 8,                  // expirar en minuto 8
    // ... resto del meta
  }
}
```

ColibriService ya usa `workerMinConfirmations` y `snapshotConfirmScore` para configurar el Worker.
`minMinutes` y `maxMinutes` como parámetros adicionales en `FormingCandleWorkerService.activate()`.

**Zero cambios a lógica LPSY, SL/TP, Guard** — solo se agrega el paso de validación intra-vela.

---

*Propuesta: 2026-06-01*
*Basada en: análisis NEAR SHORT + gap observado entre LPSY signal y vela de ejecución*
*Ver también: `m2-entry-at-peak2.md` | `README.md` | `failure-swing-evidence.md`*
