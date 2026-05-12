# Fase 2 — Forensics Práctica

**Objetivo:** rastrear flujos de fondos on-chain como lo hace ZachXBT/EmberCN.
Reconstruir casos reales desde datos públicos. Construir el ojo para detectar manipulación.

**Duración estimada:** 1–2 meses.

**Conexión con lo que ya hiciste:**
El wallet tracker que construimos (BinanceCustomMultiChainWalletTracker) hace esto
de forma automatizada. Acá aprendés a hacerlo manual y visual — entendés el por qué.

---

## Contenido

### 2.1 — Dune Analytics (SQL on-chain)

**Recurso:** [Dune.com](https://dune.com) — gratuito para consultas básicas.

Dune indexa toda la blockchain y te deja hacer SQL sobre ella.
Es exactamente lo que EmberCN usa para sus análisis de wallets.

```
Ejercicios en orden:
  □ Crear cuenta y correr una query existente (buscar "token transfers" en Explore)
  □ Query básica: todos los transfers de LAB en las últimas 24h
    SELECT * FROM erc20_bsc.evt_Transfer
    WHERE contract_address = 0x7ec43cf65f1663f820427c62a5780b8f2e25593a
    ORDER BY evt_block_time DESC
    LIMIT 100

  □ Query intermedia: top 10 wallets que más LAB transfirieron esta semana
  □ Query avanzada: detectar wallets que depositaron a Binance/Bitget
    (cruzar con tabla de CEX hot wallets conocidas)
```

**Lo que vas a poder hacer:**
Replicar el análisis que hizo EmberCN de la wallet que compró LAB a $0.20
y vendió $1.13M en el ATH — pero con cualquier token.

---

### 2.2 — Herramientas visuales de rastreo

Para cuando necesitás mostrar el flujo a alguien o entenderlo rápido visualmente.

```
Herramientas:
  □ MetaSleuth (breadcrumbs.app) — gratuito, visual, drag & drop
  □ Arkham Intelligence — wallet profiling, etiquetas de exchanges
  □ Bubblemaps (bubblemaps.io) — concentración de supply visual
    → Ideal para el primer check de cualquier token (Capa 0)
```

**Ejercicio práctico:**
Meter la wallet principal de LAB en MetaSleuth y mapear a dónde fue el dinero.
Comparar con lo que detectó nuestro wallet tracker automático.

---

### 2.3 — Caso de estudio: reconstruir LAB desde cero

El mejor ejercicio es reconstruir lo que ya sabemos, pero sin las herramientas que construimos.
Solo Etherscan/BSCScan + Dune + MetaSleuth.

```
Objetivo: reconstruir la investigación de EmberCN y ZachXBT
  □ Encontrar las wallets que acumularon LAB antes del pump
  □ Rastrear los depósitos a Bitget/KuCoin previos al ATH
  □ Confirmar los 911 ETH en Tornado Cash
  □ Calcular el profit de la wallet insider ($1.13M)
  □ Documentar el flujo completo en un reporte

Fuente de datos ya documentada: docs/colaboracion/operaciones/activas/LABUSDT-alpes.md
Wallets conocidas: 0xb61d2e77... | 0x36F...0C291 | 0xDd7... | 0x659...
```

---

### 2.4 — Primer caso propio

Cuando estés cómodo con LAB, elegir un token nuevo con señales de manipulación
y hacer la investigación completa sin guía — aplicando las 4 Capas de
`docs/analisis-mercado/investigacion-tokens/README.md`.

```
Criterios para elegir el caso:
  □ Token con pump reciente >200%
  □ Supply concentrado visible en Bubblemaps
  □ Sin respuesta clara del equipo ante preguntas de comunidad
  □ Idealmente: ZachXBT o SpecterAnalyst lo mencionaron

Documentar en: docs/equipo/traders/diego/estudio/02-forensics-practica/casos/
```

---

## Checkpoint — cuándo pasar a Fase 3

```
✅ Podés hacer una query básica en Dune sobre transfers de un token
✅ Reconstruiste el caso LAB desde datos públicos
✅ Completaste un caso propio con reporte escrito
✅ Podés responder: "¿Esta wallet es insider?" con datos on-chain
```
