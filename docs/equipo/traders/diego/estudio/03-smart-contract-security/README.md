# Fase 3 — Smart Contract Security

**Objetivo:** encontrar vulnerabilidades en contratos antes de que las exploten otros.
Participar en competencias de auditoría pagadas (Code4rena, Sherlock).

**Duración estimada:** 2–4 meses para primeros ingresos reales.

**Por qué esta fase abre ingresos:**
Un auditor junior en Code4rena puede ganar $500–$5,000 por competencia dependiendo
de los bugs que encuentre. Los mejores auditores ganan $50,000–$200,000/año solo en bounties.

---

## Contenido

### 3.1 — Vulnerabilidades clásicas de contratos

Las categorías de bugs que aparecen en el 80% de los exploits reales.

```
Estudiar en orden:
  □ Reentrancy — el bug del hack de The DAO (2016, $60M)
  □ Integer overflow/underflow — SafeMath y por qué existe
  □ Access control — funciones que deberían ser onlyOwner y no lo son
  □ Front-running — bots que ven tu transacción antes de que se mine
  □ Flash loan attacks — pedir prestado millones por un bloque
  □ Oracle manipulation — manipular el precio que ve el contrato

Recurso: SWC Registry (Smart Contract Weakness Classification)
  → swcregistry.io — lista completa con ejemplos
```

---

### 3.2 — Damn Vulnerable DeFi

**Recurso:** [damnvulnerabledefi.xyz](https://www.damnvulnerabledefi.xyz) — gratuito.

18 retos de DeFi con vulnerabilidades reales. Más avanzado que Ethernaut,
específicamente diseñado para el contexto DeFi (flash loans, pools, oracles).

```
Retos recomendados para empezar:
  □ 1. Unstoppable (flash loans básicos)
  □ 2. Naive receiver (reentrancy simple)
  □ 5. The Rewarder (timing attacks)
  □ 6. Selfie (governance attacks)
  □ 8. Puppet (oracle manipulation)
```

---

### 3.3 — Code4rena y Sherlock

Competencias públicas de auditoría. Un protocolo paga un premio ($10K–$500K),
auditores compiten durante 1–4 semanas para encontrar bugs.
El premio se distribuye según gravedad y originalidad de los bugs encontrados.

```
Plataformas:
  □ Code4rena (code4rena.com) — la más grande, más competencia
  □ Sherlock (sherlock.xyz) — más estructurado, buen para empezar
  □ Immunefi (immunefi.com) — bug bounties permanentes de protocolos

Estrategia para empezar:
  → Auditar competencias ya cerradas primero (los resultados son públicos)
  → Leer qué bugs encontraron otros auditores
  → Intentar encontrarlos vos antes de leer la solución
  → Cuando encontrés algo en una competencia cerrada que no estaba reportado
    → estás listo para competir en vivo
```

---

### 3.4 — Herramientas de auditoría

```
□ Foundry — framework de testing para contratos (reemplaza Hardhat)
□ Slither — análisis estático automático (encuentra bugs simples al instante)
□ Mythril — análisis simbólico (más profundo, más lento)
□ Tenderly — simulación de transacciones y debugging visual
```

---

## Checkpoint — cuándo considerás que estás en nivel profesional

```
✅ Completaste Damn Vulnerable DeFi (mínimo 10 retos)
✅ Encontraste al menos 1 bug válido en competencia de Code4rena/Sherlock
✅ Podés explicar reentrancy, flash loan attack y oracle manipulation
   sin ayuda externa
✅ Usás Slither para análisis automático de nuevos contratos
```
