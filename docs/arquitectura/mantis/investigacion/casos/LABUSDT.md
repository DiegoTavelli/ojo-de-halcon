# Caso LAB — Lección Fundacional

**Fecha:** Mayo 2026
**Resultado:** ~$240 de pérdida en operaciones con SHORT
**Por qué importa:** el caso que definió la diferencia entre Mantis y Bomb,
y el que estableció la obligatoriedad de la Capa 0 y la Capa 4 en la investigación.

---

## Cronología

```
Oct 2025   — TGE (Token Generation Event). Launch price: $0.07
              Equipo+investors: 50% del supply | Circulando: 7.65% | Vesting hasta 2027

3 may 2026 — Mobile app lanzada → catalizador consumido
6 may 2026 — ATH: $4.95 (+519% desde el TGE, +70x para insiders de presale)
             Rechazo inmediato -12% post-ATH → ATH confirmado en retrospectiva

7 may 2026 — Diego entra SHORT en posición. Análisis técnico parecía sólido.
             Lo que faltaba: Capa 0 (el supply concentrado lo hacía manipulable)

8 may 2026 — ZachXBT publica investigación: acusa a Vova Sadkov (founder) por nombre
             Ofrece $10K de recompensa por evidencia adicional
             SpecterAnalyst confirma: exchange cómplice, concentración coordinada
             EmberCN identifica wallet insider con $1.13M de profit on-chain
             Bitget: holder masivo ($1.2B en LAB) → orderbook era spoofing coordinado

             Lo que pasó ese día: LAB subió de $4 → $7 en 1 hora y volvió a $4
             → Stop-out o pérdida agravada por el spike artificial

9 may 2026 — Confirmaciones adicionales:
             3 wallets con exactamente 714,300 LAB moviéndose simultáneamente
             911 ETH depositados en Tornado Cash por el equipo
             Equipo publica roadmap con airdrop en agosto 2026
             (señal: comprando tiempo para distribuir el resto del supply)

             KuCoin funding: 0.1168% | Binance funding: 0.005%
             → KuCoin absorbiendo ventas para no mover el precio en Binance
```

---

## Los dos errores críticos

**Error 1 — Saltear Capa 0:**
Con 7.65% del supply circulando y 50% en manos de insiders con +70x de ganancia,
el token podía ser movido a $7 o a $10 o a $15 con relativamente poco capital.
El RSI, el funding, el volumen — todo puede ser fabricado cuando controlás el float.

El análisis técnico era correcto *para un mercado libre*. LAB no era un mercado libre.

**Error 2 — No ejecutar Capa 4 a tiempo:**
ZachXBT publicó el 8 de mayo. Con esa información, la estrategia correcta era:
- Cerrar el SHORT inmediato (el equipo tenía recursos para seguir manipulando)
- Entrar Bomb en el próximo ATH (cuando distribuyan el último tramo)
- Hold pasivo meses hasta que el colapso estructural se complete

En cambio, la posición quedó atrapada en el spike artificial del 8 de mayo.

---

## Lo que debería haber ocurrido

**Si se hubiera ejecutado el framework completo el 7 de mayo:**

```
Capa 0: Supply 7.65% circulando, equipo 50%, vesting hasta 2027
         → ROJO. Este token es manipulable a voluntad.
         → NO Mantis. Solo Bomb si ATH confirmado.

Capa 4: ZachXBT aún no había publicado (publicó el 8)
         → Neutral ese día.
         → Pero Capa 0 ya era suficiente para descartar Mantis.

Veredicto 7 mayo: Bomb candidato. Esperar confirmación de ATH.
Veredicto 8 mayo (con ZachXBT): Bomb inmediato. ATH $4.95 ya confirmado.

Acción correcta:
  Entry Bomb: ~$4.60 (primer rebote post-ATH)
  Leverage: 5x | Margen: $200 | Notional: $1,000
  Liq estimada: $5.52 → sobre el ATH $4.95 × 1.10 = $5.44 ✓
  TP: $0.20 (-95.6%)
  PnL esperado: ~$956 sobre $200 de margen
  Hold pasivo, sin monitoreo activo, sin SL.
```

---

## Reglas derivadas de este caso

1. **Capa 0 es bloqueante.** Supply < 15% circulando + insiders > 40% → NO Mantis sin importar el técnico.

2. **El spike artificial es la firma del Tipo B.** Cuando un token sube 50-100% en 1 hora y vuelve al nivel anterior, no es volatilidad — es squeeze para cazar stops. Solo ocurre cuando hay un actor con capital suficiente para mover el precio artificialmente.

3. **Cuando ZachXBT nombra al founder = estrategia Bomb automática.** El colapso es cuestión de tiempo, no de "si". El monitoreo técnico activo (Mantis) es contraproducente — te saca con el spike antes del colapso real.

4. **Roadmap post-acusación = señal de distribución activa.** El airdrop de agosto 2026 publicado el 9 de mayo era exactamente eso: narrativa para sostener el precio 3 meses más mientras distribuyen el resto del supply. Cuanto más específico el roadmap post-acusación, más sospechoso.

5. **Funding divergente multi-exchange = manipulación activa.** KuCoin 0.1168% vs Binance 0.005% no es aleatorio — es un exchange absorbiendo ventas para que el precio de referencia (Binance) no caiga. Detectarlo requiere BinanceCustomMultiExchangeFunding.

6. **El sizing mató la operación, no el análisis.** La tesis direccional era correcta (LAB iba a caer). El error fue el mecanismo: Mantis con SL porcentual en un token Tipo B. Con Bomb y margen acotado, la misma tesis direccional correcta se convierte en ganancia grande.

---

## Estado actual (referencia)

LAB fue a ~$20 algún tiempo después (el pump continuó más de lo esperado por el
sostenimiento coordinado del equipo + Bitget), pero eventualmente estructuras así colapsan.
El punto del caso no es que "hubiera ganado" — es que el riesgo de pérdida era asimétrico
con Mantis y simétrico con Bomb.

Con Bomb a $4.60 y liq en $5.52: podías aguantar hasta $20 sin liquidación (5x leverage
desde $4.60 → liq $5.52, no $20). Con Mantis y SL porcentual: cualquier spike artificial
te sacaba antes del colapso.

---

## Fuentes verificadas

- ZachXBT acusación a Vova Sadkov (founder LAB): Mayo 2026
- SpecterAnalyst confirmó coordinación exchange-equipo
- EmberCN identificó wallet insider: $1.13M profit on-chain
- Bitget como holder masivo: confirmado on-chain
- Tornado Cash: 911 ETH confirmados por investigadores
- Split coordinado: 3 wallets × 714,300 LAB exactos
- Documentación interna: docs/analisis-mercado/investigacion-tokens/LABUSDT/
