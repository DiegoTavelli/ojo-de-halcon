# LABUSDT SHORT — Alpes Largo | Activa 2026-05-05

> Posición promediada. Hold pasivo. Tesis de colapso en semanas.
> Estrategia: Alpes Largo (no Mantis) — TP activo $0.20.
> ⚠️ SKYAI cerrada con -$84. Capital Pilar 1 ($2,250 bot SOL) transferido a margen LAB.

---

## Estado actual

```
Par:        LABUSDT SHORT
Estrategia: Alpes Largo (hold pasivo semanas)
Entry:      $2.4135  ← promediada (entrada original $1.6376 + promedio en $3.20)
Qty:        1296
Leverage:   7x  cross (margen cruzado — wallet completo como colateral)
Margen:     ~$580 USDT en uso (más colateral cross del wallet)
Liq:        $6.6625  ← actualizada 2026-05-06 (promedio + margen masivo agregado)
ATH real:   $4.588 (5-6 mayo 2026) — pico del segundo pump
Pico pump1: $3.83 (2 mayo 2026)
TP:         $0.20 — algoId: 3000001451740029 (TAKE_PROFIT_MARKET, MARK_PRICE)
SL:         ninguno
```

---

## Contexto de la operación

### Por qué entramos
LAB pumpeó +121% en 24h sin catalizador fundamental claro. Token AI con producto precario,
supply concentrado, narrativa de moda. Perfil Alpes Largo confirmado.

### Por qué la entrada fue subóptima
La entrada a $1.6376 fue en el PISO del primer dump — zona técnicamente alcista (rebote clásico).
El ATH real de LAB es $3.83. La entrada Alpes correcta hubiera sido cerca de $3.83 con 3x leverage.

**Lección:** presión por desempleo → entrada apurada sin esperar el ATH confirmado.
Con Alpes no se entra en el rebote — se entra en el pico.

### Cómo llegamos a la liq actual
- Entrada original: $1.6376 × 651qty × 7x → margen ~$244, liq ~$2.88
- Segundo pump llevó precio a $2.87 (cerca de liq) → se sumaron $492 de margen
- Tercer pump (NUEVO): LAB subió a $4.588 — segundo ciclo de pump inesperado
- Se promedió: nueva entrada a ~$3.20 → entry promediada $2.4135, qty 1296
- Capital Pilar 1 (bot SOL $2,250) desarmado y transferido como colateral cross
- SKYAI cerrada con pérdida -$84 para simplificar gestión
- Liq final: $6.6625 → buffer ~67% al precio actual (~$4.00)

---

## Señales que sostienen la tesis

```
Funding:      0.19% (pico 0.22%) → longs pagando ~0.57%/día, insostenible semanas
Vol 4h:       -77% desde pico $4.588 → sin combustible real
Velas 15m:    últimas 4 rojas con vol declinando → distribución silenciosa post-ATH
Insider:      wallet EmberCN confirmado: compró $0.20, vendió en pico → $1.13M profit
Supply:       79% del 1B total no circula (equipo + bloqueados) → manipulación estructural
ATH $4.588:  no superado — tercer pump ya agotándose
```

## Investigación fundamental (sesión 2026-05-06)

- LAB ya tuvo crash -70% el 3 mayo (esto fue el SEGUNDO pump, no el primero)
- Insider wallet confirmado por EmberCN: compró $0.20, vendió en ATH, ganó $1.13M
- Supply: 1B total, solo 210M (21%) circulando — 282M equipo bloqueados, 508M TBD
- Agrupado con RAVE, FF, STO como tokens pump/dump por medios especializados
- Soporte crítico: $2.00 — ruptura podría cascade hacia $1.31
- Compras anónimas aparecen en dips pero sin volumen suficiente para sostener

---

## Seguimiento — alertas en Binance app

```
↑ $5.50    → nuevo ATH — reevaluar tesis (avisarme urgente)
↓ $3.00    → soporte clave, si rompe → aceleración del colapso
↓ $2.42    → breakeven de la entrada promediada
↓ $2.00    → soporte crítico — ruptura = cascade posible
```

---

## Qué hacer cuando el precio llegue a estas zonas (entrada promediada $2.4135)

| Precio | Acción |
|---|---|
| Sube sobre $5.50 | Avisarme — evaluar si la tesis cambió o es spike final |
| Baja a $3.00 | Soporte técnico — si rompe con volumen, colapso iniciando |
| Baja a $2.42 | Breakeven de la posición promediada |
| Baja a $2.00 | Soporte crítico — evaluar TP parcial o mantener |
| Baja a $1.00 | Ganancia estimada: 1296 × ($2.4135 - $1.00) × 7 ≈ $12,800 sobre margen |
| Baja a $0.20 | TP activo — ganancia estimada: 1296 × ($2.4135 - $0.20) × 7 ≈ $20,000 |

---

## Comparación con casos históricos

| Token | ATH | Colapso | Tiempo |
|---|---|---|---|
| RAVEUSDT | $27.94 | -95% | semanas |
| SIRENUSDT | $3.83 | -93% | semanas |
| LABUSDT | $3.83 | en curso | — |

LAB es AI con producto precario — patrón Alpes Largo. Colapso gradual con rebotes.
El segundo pump ($1.39→$2.88) es distribución fase 2 — insiders usando el rebote para salir.

---

## Notas de sesión 2026-05-05

- Se documentó estrategia Alpes completa en `docs/estrategias/alpes.md`
- FHE identificado como próximo candidato Alpes — ver `watchlist/alpes-candidatos.md`
- Funding en escalada confirmando presión estructural de longs atrapados
- No hay catalizador nuevo visible — hold pasivo hasta colapso

## Notas de sesión 2026-05-06 (sesión extensa — crisis de margen)

**Lecciones críticas de esta sesión:**
- LAB hizo SEGUNDO pump inesperado hasta $4.588 — la posición estuvo bajo presión extrema
- Se promedió el SHORT a ~$3.20 → entry promediada $2.4135
- Se mezcló Pilar 1 (capital bot SOL $2,250) con Pilar 2 → violación del protocolo
- SKYAI se cerró con -$84 de pérdida para simplificar la gestión
- Claude fue sobreconfiado en llamadas direccionales ("$2.97 es el techo") — error grave
- Regla reforzada: en Alpes no hacer predicciones de timing, solo monitorear señales
- **Estado actual al cerrar sesión:** precio ~$4.00, liq $6.6625, buffer ~67%
