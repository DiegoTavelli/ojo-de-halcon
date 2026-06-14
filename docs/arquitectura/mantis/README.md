# Mantis — Arquitectura del Sistema

> "La mantis es absolutamente inmóvil hasta que la presa llega al punto exacto."

Sistema de short en tokens con pump activo. Cubre dos estrategias según el perfil del token:
- **Mantis** — short táctico en agotamiento técnico: horas/días
- **Bomb** — short de convicción en colapso estructural: semanas/meses

La diferencia entre los dos no es el mecanismo de entrada — es el nivel de convicción
que genera la investigación previa. La investigación determina qué estrategia aplicar.

---

## Índice de documentos

| Archivo | Contenido |
|---|---|
| `README.md` | Este archivo — mapa del sistema |
| `investigacion/README.md` | Las 4 capas de investigación + pipeline completo |
| `investigacion/red-flags.md` | Señales de alarma on-chain y de tokenomics |
| `investigacion/herramientas.md` | Tools accesibles: gratuitas, de pago, on-chain |
| `investigacion/casos/LABUSDT.md` | Caso LAB — lección fundacional del sistema |
| `investigacion/casos/RAIN-2026-06.md` | Caso RAIN — red flag temprana, detección pre-entrada |
| `deteccion/README.md` | Cómo encontrar candidatos: Binance listings, Alpha, pantalla Futuros |
| `estrategia/README.md` | Sistema de entrada/salida: SL ATR, trailing 3 fases, Trigger 1m |

---

## El problema central que Mantis resuelve

Hay dos tipos de tokens que pumpearon con lógicas completamente distintas:

```
TIPO A — Pump orgánico / FOMO genuino
  Impulsado por: listing nuevo, narrativa de sector, FOMO retail
  Insiders: participan pero no controlan todo el flujo
  Caída: predecible técnicamente — RSI, funding, volumen son señales reales
  Riesgo para el short: timing (cuándo entra)
  Estrategia: Mantis técnico

TIPO B — Pump coordinado / Manipulación explícita
  Impulsado por: insiders con 70-90% del supply, CEX cómplice, bots coordinados
  Insiders: controlan el orderbook, pueden hacer subir el precio a voluntad
  Caída: inevitable por estructura pero NO predecible en timing
  Riesgo para el short: squeeze artificiales, spikes hasta 50-100% extras antes de caer
  Estrategia: Bomb (si ATH confirmado) o no entrar (si el pump puede continuar)
```

**La lección LAB:** era Tipo B. Entrar con Mantis (timing técnico, SL porcentual)
fue incorrecto. La respuesta correcta era Bomb desde el ATH confirmado con SL inexistente.
O directamente no entrar hasta confirmar el ATH.

**El riesgo del Tipo B con Mantis:** el exchange cómplice puede hacer subir el precio
+70% en una hora (exactamente lo que pasó con LAB: $4 → $7 → $4 en 60 minutos)
para cazar todos los stops antes de la caída real.

---

## Flujo de decisión — resumen en una página

```
DETECCIÓN
  Veo token con +30-40% en las últimas 24h en Binance Futures
       ↓
INVESTIGACIÓN (4 capas — ver investigacion/README.md)
  Capa 0: Tokenomics — supply, float, vesting, TGE
  Capa 1: Perfil del pump — velocidad, catalizador, market cap
  Capa 2: Narrativa — sector activo, equipo hablando, call channels
  Capa 3: Riesgo on-chain — concentración wallets, funding multi-ex
  Capa 4: Reputación — ZachXBT, SpecterAnalyst, EmberCN, mixers
       ↓
CLASIFICACIÓN
  ┌────────────────────────────────────────────────────────────┐
  │  Semáforo Investigación                                    │
  │                                                            │
  │  🟢 Pump orgánico, float razonable, sin investigadores     │
  │     → Mantis técnico (entrada por agotamiento RSI)         │
  │                                                            │
  │  🟡 Señales mixtas — algo manipulado pero sin convicción   │
  │     → Esperar más señales | Bomb si confirma ATH           │
  │                                                            │
  │  🔴 Capa 4 con ZachXBT Nivel 2-3, CEX cómplice,           │
  │     supply concentrado, vesting activo                     │
  │     → NO Mantis | Bomb desde ATH confirmado                │
  │                                                            │
  │  ❌ Listing reciente <48h, narrativa fuerte, funding sube  │
  │     → No operar. El pump puede continuar días.             │
  └────────────────────────────────────────────────────────────┘
       ↓
EJECUCIÓN (según clasificación)
  Mantis → investigacion/entrada/ (mecanismo técnico)
  Bomb   → estrategias/conviction/bomb.md (hold pasivo)
```

---

## Estado de desarrollo

### Fase 1 — Investigación ✅ COMPLETA
- [x] Framework de 4 capas documentado
- [x] Caso LAB analizado en profundidad
- [x] Caso RAIN documentado (detección pre-entrada)
- [x] Red flags por categoría con umbrales
- [x] División de trabajo Claude/Diego

### Fase 2 — Detección ✅ COMPLETA (v1)
- [x] Protocolo semanal: Binance listings + Capa 0 anticipada
- [x] Fuentes: Binance Alpha, Futuros nuevos, pantalla Futuros
- [x] Formato de watchlist estándar
- [x] Caso BTW como ejemplo de detección

### Fase 3 — Estrategia de entrada v1 ✅ DOCUMENTADA
- [x] Condiciones de entrada: Grupos A+B+C
- [x] SL basado en ATR (no porcentual fijo)
- [x] Trailing SL en 3 fases
- [x] Trigger 1m: 4 señales de salida anticipada
- [x] TP_base por ATR × 3
- [ ] Validación manual: primeras 10-20 operaciones reales
- [ ] Backtest histórico sobre casos conocidos (BTW, CLO, LAB)
- [ ] Implementación en motor NestJS (después de validación manual)

---

## Principio guía

La investigación no es opcional — es el edge.

En un mercado normal, el edge técnico (RSI, funding, volumen) es suficiente.
En tokens manipulados, el técnico es una ilusión: los insiders pueden hacer que
cualquier indicador diga lo que quieren momentáneamente.

El edge real en Mantis es saber antes de entrar si el token puede ser movido
a voluntad o si el pump responde a fuerzas de mercado genuinas.
Sin esa distinción, el sistema es una ruleta rusa.
