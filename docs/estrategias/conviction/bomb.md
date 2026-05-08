# 💣 Bomb — SHORT en colapso inevitable, sin SL, hold de meses

Estrategia de convicción máxima en tokens con perfil pump/dump confirmado.
Entra desde el ATH con capital acotado, sin stop loss, apalancado para maximizar
el colapso hacia casi cero. La liquidación es el único límite — y está calculada
para que ningún spike falso la alcance.

**Alpes:** tiene SL, 3x, capital conservador, horizonte semanas.
**Bomb:** sin SL, 5x, capital que aceptás perder entero, horizonte meses.

La entrada perfecta reemplaza al SL. Si el análisis fue correcto, no hay spike
que llegue a la liquidación. Si el análisis falla, perdés el capital de la bomba — nada más.

---

## Filosofía

Los tokens pump/dump sin fundamento real vuelven a cerca de cero.
No en días — a veces en semanas o meses — pero vuelven.

El SL en estas coins es un regalo al market maker:
los spikes falsos post-ATH están diseñados para cazar stops.
Sin SL, esos spikes no te sacan — solo fluctúan contra vos un rato y bajan solos.

La clave: **entrar desde arriba, con el ATH ya confirmado, y esperar.**

---

## Diferencia con Alpes

| Variable | Alpes | Bomb |
|---|---|---|
| SL | ATH × 1.025 (inamovible) | Sin SL |
| Leverage | 3x | 5x |
| Capital | $100 fijo | $150-300 (lo que aceptás perder) |
| Liquidación | No es el plan | Es el worst case calculado |
| Horizonte | Semanas | Meses |
| Gestión | Pasiva con SL | 100% pasiva — no tocar |
| Segunda entrada | No contemplada | Sí — si hay nuevo ATH |

---

## Matemática base

### Leverage vs distancia a liquidación (SHORT)

`liq ≈ entry × (1 + 1/leverage)`

| Leverage | Liq desde entry | Aguanta spike de |
|---|---|---|
| 3x | +33% | ✅ muy seguro |
| **5x** | **+20%** | **✅ sweet spot** |
| 7x | +14% | ⚠️ ajustado para coins volátiles |
| 10x | +10% | 🔴 spike de una vela puede liquidar |

**5x es el sweet spot de Bomb:** liq ~20% arriba, ganancia ~5-10x sobre el margen.

En coins pumpeadas los spikes falsos post-ATH son de 15-25%.
Con 5x y entrada cercana al ATH, la liq queda por encima del ATH mismo → imposible de alcanzar sin un pump nuevo real.

### PnL esperado por bomba

```
Capital:   $200 margen
Leverage:  5x
Notional:  $1,000

Si el token colapsa -70% (entry → TP):   $700 ganancia  (+350% ROI)
Si el token colapsa -95% (entry → ~$0):  $950 ganancia  (+475% ROI)
Si liquidación (worst case):             -$200
```

### Para apuntar a $2,000 de ganancia

```
Con movimiento de -95% (colapso total):
  notional_necesario = $2,000 / 0.95 = $2,105
  margen necesario   = $2,105 / 5    = $421 margen

Con movimiento de -70%:
  margen necesario = $2,000 / (0.70 × 5) = $571 margen

→ Con $200 por bomba, el máximo realista es ~$700-950 por entrada.
  Para llegar a $2,000: necesitás dos bombas, o $400+ de margen.
```

---

## La segunda bomba — el edge real

Si el token hace un **nuevo ATH después del primero**, es una segunda entrada con ventaja:

- Sabés que el ATH anterior ($X) fue resistencia confirmada
- El nuevo ATH ($X+Y) está aún más sobreextendido
- Entrás con el mismo capital, desde más arriba, con más recorrido al colapso

```
Ejemplo LAB:
  ATH1: $4.95  → primera bomba
  Si hubiera hecho ATH2: $6.50 → segunda bomba desde ahí
  Colapsando a $0.20:
    Bomba 1: $1,000 notional × 95.9% = $959
    Bomba 2: $1,000 notional × 96.9% = $969
    Total:   ~$1,928 con $400 invertidos
```

**Regla:** la segunda bomba solo se pone si el precio **supera el ATH anterior**.
Si rebota hacia el ATH sin superarlo → no es señal, es ruido.

---

## Condiciones de entrada — qué confirma el ATH

Necesitás **al menos 4 de estas 6 señales** para considerar que el ATH es el techo real:

```
□ Catalizador ya ejecutado (app lanzada, listing live, anuncio publicado)
□ Volumen de la vela del pico = máximo del token en ese ciclo
□ Funding >0.05% por 2+ períodos consecutivos desde el pico
□ RSI 1h >75 en el pico (sobrecompra confirmada)
□ Caída inmediata post-pico >10% en menos de 2 velas 4h
□ Insider selling on-chain detectado (EmberCN, Lookonchain)
```

La señal más poderosa: caída >10% post-pico en 2 velas 4h.
Eso confirma que el mercado rechazó ese nivel — el ATH ya fue.

**Cuándo NO entrar (aunque parezca buen momento):**
```
✗ Listing en exchange grande <48h del pump — puede haber liquidez nueva
✗ Call channels activos coordinando el precio
✗ Funding todavía subiendo — el pump puede continuar
✗ Sin vela de rechazo clara en el ATH
```

---

## Entrada — mecánica exacta

```
Tipo:      SHORT MARKET en confirmación, o LIMIT en primer rebote post-ATH
Capital:   $150-300 por bomba (fijo — lo que aceptás perder)
Leverage:  5x (ISOLATED — nunca cross)
SL:        NO
TP:        entry × 0.05 a 0.30 según perfil del token
           → Token con producto real: entry × 0.25 (-75%)
           → Meme puro sin fundamento: entry × 0.05 (-95%)
Liq:       se calcula automático — verificar que quede >15% sobre el ATH
```

**Verificación antes de entrar:**
```
liq_estimada = entry × 1.20   (aproximación 5x)
¿liq > ATH × 1.10?
  SÍ → entrada segura, ningún spike falso alcanza la liq
  NO → reducir leverage o esperar entrada más baja
```

---

## Hold — protocolo de no-intervención

Una vez puesta la bomba:

```
□ No mover el TP
□ No agregar margen si va en contra (dilata la pérdida, no la evita)
□ No cerrar en rebotes intermedios del -20%, -30%, -40%
□ Revisión: cada 2 semanas, no cada día
□ La única acción válida mid-trade: agregar segunda bomba si hay nuevo ATH
```

**Cuándo sí cerrar antes del TP:**
- Catalizador nuevo real confirmado (listing Binance, partnership tier-1, producto en producción real)
- Con las 3 capas de investigación → si la tesis cambió estructuralmente

---

## Selección de candidatos

El candidato ideal para Bomb:

```
✅ Pump >200% en <72h sin catalizador real sostenible
✅ Supply concentrado (top wallets >60%)
✅ Funding >0.05% sostenido durante el pump
✅ Insider wallet detectado (señal de distribución coordinada)
✅ Vesting pendiente (presión vendedora futura garantizada)
✅ Catalizador ya consumido (el evento que causó el pump ya ocurrió)

❌ Listing en exchange grande <48h — esperar
❌ Call channels activos — esperar que salgan
❌ Funding aún subiendo — el pump puede continuar
❌ Mid cap >$500M con producto real — necesita catalizador real para colapsar
```

---

## Ejemplo completo — LAB (caso real, en curso)

```
Token:     LABUSDT
Pump:      $0.80 → $4.95 (+519%) en ~5 días
Catalizador: mobile app lanzada (3 mayo 2026) — consumido
Insider:   wallet realizó $1.1M durante el pump — detectado
Vesting:   92.35% del supply aún bloqueado — presión bajista estructural
Funding:   0.065% → 0.038% → 0.018% → 0.005% (salida de longs confirmada)
Vol 4h:    -99% del pico — agotamiento total

Entrada ideal Bomb:
  ATH confirmado: $4.95 (pico 6 mayo, rechazo inmediato -12%)
  Entrada:        $4.60 (primer rebote post-rechazo)
  Leverage:       5x | Margen: $200 | Notional: $1,000
  Liq estimada:   $4.60 × 1.20 = $5.52
  ✅ $5.52 > $4.95 × 1.10 = $5.44 — margen sobre el ATH confirmado

TP objetivo:    $0.20 (-95.6%)
PnL esperado:   $1,000 × 95.6% = $956  (+478% sobre margen)

Segunda bomba (si hubiera hecho nuevo ATH >$4.95):
  Entrada 2:  nuevo ATH confirmado + 5%
  Margen 2:   $200 adicionales
  PnL total estimado (ambas a $0.20): ~$1,920
```

---

## Alertas de seguimiento pasivo

Una vez entrada la bomba, poner 2 alertas en Binance app:

```
ALERTA ↑ NUEVO ATH  = ATH_conocido × 1.05
  → Si suena: evaluar segunda bomba desde el nuevo ATH

ALERTA ↓ COLAPSO    = entry × 0.50
  → Si suena: verificar que el TP sigue válido, no hacer nada más
```

---

## Casos de referencia

| Token | ATH | Entry ideal | TP | Colapso esperado |
|---|---|---|---|---|
| LABUSDT | $4.95 | $4.60 | $0.20 | -95.6% |
| RAVEUSDT | $27.94 | $26.00 | $1.40 | -94.6% |
| SIRENUSDT | $3.83 | $3.60 | $0.20 | -94.4% |

---

## Diferencia con Mantis y Alpes

| | Mantis | Alpes | **Bomb** |
|---|---|---|---|
| Objetivo | Agotamiento técnico | Techo + SL | **Techo sin SL** |
| Timeframe | Horas/días | Semanas | **Meses** |
| SL | Estructural | ATH × 1.025 | **Sin SL** |
| Leverage | 7x | 3x | **5x** |
| Capital | Por score | $100 fijo | **$150-300 (aceptable perder)** |
| Gestión | Activa | Pasiva con SL | **100% pasiva** |
| Segunda entrada | No | No | **Sí, si hay nuevo ATH** |
| Worst case | SL tocado | SL tocado | **Liquidación = -$200** |

---

## Última actualización: 2026-05-07
