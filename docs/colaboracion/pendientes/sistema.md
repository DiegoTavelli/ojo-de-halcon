# Pendientes del Sistema

> Este archivo es un índice. El detalle completo vive en `docs/pendientes.md`.
> Los pendientes de desarrollo de agentes están en `canal/para-ingeniero.md`.

---

## Estado rápido

| Área | Archivo completo |
|---|---|
| Backtesting Pilar 1 | `docs/pendientes.md` → sección Pilar 1 |
| Motor + scanner + colibri-guard | `canal/para-ingeniero.md` → ítems [ ] abiertos |
| Estrategia Alpes | `docs/estrategias/alpes.md` |
| Protocolo operativo | `docs/protocolo-operativo/README.md` |

---

## Próximas prioridades (resumen ejecutivo)

### Alta prioridad
1. **[BUG CRÍTICO]** colibri-guard + mantis-scanner: `--no-autorestart` en todos los pm2 start
2. **[BUG]** mantis-scanner: ENTRY_SIGNAL se emite cada tick mientras score ≥7
3. **[BUG]** colibri-guard: placeTrailingStop no valida algoId — falla silenciosa
4. **[FEATURE]** ALERT:MANTIS:MOMENTUM_STALL — detección de consolidación post-entrada

### Media prioridad
5. Arquitectura Fase 2: scripts llamar motor HTTP (no Binance directo)
6. ATR-aware callback en colibri-guard
7. Framework config TP/SL/TS por momentum ("preset de entrada")
8. capital-state.json + trade-log.json: capturar PnL real al cerrar

### Baja prioridad
9. Consolidar Integrado V2 final (Pilar 1 Direccional)
10. Automatizar pipeline SMC+BB → Ojo de Halcón
11. colibri-guard: soporte multi-TP (60/40 split)

---

## Análisis multi-exchange — implementado 2026-05-08

### ✅ Completado — lección LAB

Identificamos que el análisis basado solo en datos de Binance tiene un gap crítico:
si el exchange aliado sostiene el precio artificialmente, no lo vemos desde Binance.
Se implementaron dos tools MCP nuevas para detectar manipulación coordinada.

**[✅ DONE] BinanceCustomMultiExchangePrice — precio multi-exchange via CoinGecko**
- Compara precio de cualquier token en todos los exchanges que lo listen (spot)
- Alerta automática si spread >3% entre exchanges (soporte artificial)
- API gratuita, sin key requerida
- Primer hallazgo LAB (2026-05-08): precios alineados $4.27–$4.37, sin gap real
- Código: `src/tools/custom/multiExchangePrice.ts`

**[✅ DONE] BinanceCustomMultiExchangeFunding — funding multi-exchange**
- Compara funding en Binance, Bybit, OKX y KuCoin en paralelo
- Alerta automática si divergencia >0.05% entre exchanges
- APIs públicas gratuitas (sin key)
- Primer hallazgo LAB (2026-05-08): **KuCoin 0.0794% vs Binance 0.005%** → longs coordinados en KuCoin explican la caída más lenta de lo esperado
- Código: `src/tools/custom/multiExchangeFunding.ts`

**[✅ DONE] Fórmula PnL correcta — documentada en bomb.md**
- Fórmula SHORT: `PnL = qty × (entry - exit)`
- qty = `(margen × leverage) / entry`
- ROI = `PnL / margen × 100`
- Regla crítica: margen agregado cross NO aumenta qty ni ganancia máxima
- Documentado con lección LAB y tabla de ejemplos en `docs/estrategias/conviction/bomb.md`

### Pendiente — baja prioridad
**[FEATURE] Tracking on-chain de wallets insider**
- Monitorear wallets detectadas (EmberCN) moviendo tokens a exchanges
- Señal más temprana de distribución coordinada
- Requiere integración con APIs on-chain (Etherscan/BSCscan/etc.)

---

## Arquitectura de documentación — pendiente 2026-05-08

### Contexto
La documentación creció orgánicamente y no tiene un mapa de navegación claro.
Tampoco hay separación explícita entre "qué hacer" (estrategias), "cómo investigar" (análisis) y "trabajo activo" (colaboración).

### Tareas

**[FEATURE] Crear `docs/ARQUITECTURA.md` — mapa maestro de navegación**
- Una sola página que muestre cómo se conectan todos los documentos
- Responde: ¿quiero operar? ¿quiero investigar un token? ¿quiero entender el sistema?
- Cada sección enlaza al documento correcto con una línea de descripción

**[REFACTOR] Definir separación clara entre secciones**
- `docs/estrategias/` → QUÉ hacer (protocolos, reglas, parámetros)
- `docs/analisis-mercado/` → CÓMO investigar (ciclos, investigación tokens, backtesting)
- `docs/colaboracion/` → trabajo vivo (operaciones activas, watchlists, reportes, canal)
- `docs/equipo/` → quién hace qué (agentes, traders, perfiles)
- `docs/protocolo-operativo/` → flujo operativo unificado (absorber o referenciar)

**[CONTENT] Poblar `docs/analisis-mercado/investigacion-tokens/bomb/`**
- Template de investigación de candidatos Bomb (4 capas adaptadas)
- Casos de estudio ZachXBT: RAVE, SIREN, WLD, SPC con datos históricos
- Guía de clasificación por nivel (1/2/3) con criterios específicos

**[REFACTOR] Revisar todos los README y cross-references**
- Cada carpeta debería tener un README que explique su contenido
- Verificar que todos los enlaces en CLAUDE.md y docs/ apunten a rutas válidas
- Resolver referencias rotas post-movimiento de investigacion-tokens/

---

## Protocolo operativo — referencia

Todo el flujo de operación está en `docs/protocolo-operativo/`:
- `README.md` — índice + 5 pasos
- `01-analisis.md` — candidatos, fases pump, checklists
- `02-funding.md` — semáforo + regla contextual
- `03-estrategias.md` — SHORT y LONG completo
- `04-ejecucion.md` — testnet, revisión, producción
- `lecciones.md` — todas las lecciones por tema
