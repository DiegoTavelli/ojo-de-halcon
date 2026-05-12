# Fase 1 — Fundamentos On-Chain

**Objetivo:** entender qué es un contrato inteligente, cómo se llama,
cómo emite eventos y cómo leer transacciones a nivel técnico.

**Duración estimada:** 2–4 semanas a ritmo propio.

**Tu ventaja:** ya usaste `eth_getLogs` en el wallet tracker.
Lo que aprendás acá va a conectar directo con código que ya escribiste.

---

## Contenido

### 1.1 — Solidity básico

**Recurso:** [CryptoZombies](https://cryptozombies.io) — gratuito, gamificado.

```
Completar:
  □ Lección 1 — Making the Zombie Factory (estructuras, funciones, mappings)
  □ Lección 2 — Zombies Attack Their Victims (herencia, storage vs memory)
  □ Lección 3 — Advanced Solidity Concepts (eventos, payable, modifiers)
  □ Lección 4 — Zombie Battle System (interfaces, interacción entre contratos)

No es necesario completar todo antes de avanzar a 1.2.
Lecciones 1–3 son suficientes para entender contratos de tokens (ERC-20).
```

**Lo que vas a entender al terminar:**
- Qué es un `event Transfer(address,address,uint256)` y por qué lo filtramos con `eth_getLogs`
- Por qué los contratos de LAB emiten un log en cada transferencia
- Cómo leer el ABI de un contrato en Etherscan

---

### 1.2 — Leer contratos reales en Etherscan/BSCScan

Sin escribir código — solo leer lo que ya está desplegado.

```
Ejercicio práctico:
  □ Ir al contrato LAB en BSCScan:
    0x7ec43cf65f1663f820427c62a5780b8f2e25593a
  □ Tab "Contract" → leer las funciones principales
  □ Tab "Events" → ver los Transfer que detectamos con el wallet tracker
  □ Tab "Holders" → ver concentración de supply
  □ Comparar con un token sano (ej: USDC) — notar diferencias
```

**Preguntas para responder solo:**
1. ¿Qué función llama alguien cuando transfiere LAB?
2. ¿Cuántos holders tiene LAB vs USDC?
3. ¿El contrato tiene función `mint`? ¿Quién puede llamarla?

---

### 1.3 — Ethernaut (retos de seguridad)

**Recurso:** [Ethernaut](https://ethernaut.openzeppelin.com) — gratuito, on-chain real.

Aprendés atacando contratos vulnerables en una testnet.
Cada nivel es un contrato que tenés que "hackear" para pasar.

```
Completar (orden recomendado para empezar):
  □ Nivel 0 — Hello Ethernaut (setup de MetaMask + consola)
  □ Nivel 1 — Fallback (entender payable y fallback functions)
  □ Nivel 2 — Fal1out (constructor mal escrito — error real de producción)
  □ Nivel 4 — Telephone (entender tx.origin vs msg.sender)
  □ Nivel 9 — King (reentrancy simple)

Los niveles posteriores son más avanzados — avanzar según ritmo.
```

---

## Checkpoint — cuándo pasar a Fase 2

```
✅ Podés leer un contrato ERC-20 en Etherscan y entender las funciones
✅ Sabés qué es un evento y por qué aparece en eth_getLogs
✅ Completaste CryptoZombies lecciones 1–3
✅ Completaste Ethernaut niveles 0–4
```

Pasás a Fase 2 cuando puedas responder: "¿Qué pasó en esta transacción?"
leyendo directamente en el explorador, sin ayuda.
