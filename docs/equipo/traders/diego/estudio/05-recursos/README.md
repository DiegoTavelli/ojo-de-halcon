# Fase 5 — Recursos y Comunidades

Links, herramientas y comunidades para el camino de blockchain forensics y smart contract security.
Esta carpeta es viva — agregar recursos a medida que los descubrís y validás.

---

## Plataformas de aprendizaje

| Recurso | Qué es | Costo |
|---|---|---|
| [CryptoZombies](https://cryptozombies.io) | Solidity gamificado desde cero | Gratis |
| [Ethernaut](https://ethernaut.openzeppelin.com) | Retos de seguridad on-chain reales | Gratis |
| [Damn Vulnerable DeFi](https://www.damnvulnerabledefi.xyz) | 18 retos DeFi: flash loans, oracles, governance | Gratis |
| [RareSkills](https://www.rareskills.io) | Solidity avanzado, EVM internals | Gratis / pago |
| [Secureum](https://secureum.xyz) | Bootcamp de auditoría (por cohortes) | Gratis |

---

## Herramientas de investigación on-chain

| Herramienta | Uso principal | URL |
|---|---|---|
| Dune Analytics | SQL sobre blockchain completa | dune.com |
| MetaSleuth | Rastreo visual de flujo de fondos | breadcrumbs.app |
| Bubblemaps | Concentración de supply visual | bubblemaps.io |
| Arkham Intelligence | Wallet profiling, etiquetas CEX | arkham.xyz |
| Etherscan / BSCScan | Explorador de bloques ETH / BSC | etherscan.io / bscscan.com |
| Revoke.cash | Revocar aprobaciones de contratos | revoke.cash |
| Scam Sniffer | Detectar sitios de phishing | scamsniffer.io |

---

## Herramientas de auditoría

| Herramienta | Uso | Instalación |
|---|---|---|
| [Foundry](https://getfoundry.sh) | Framework de testing para Solidity | `curl -L https://foundry.paradigm.xyz \| bash` |
| [Slither](https://github.com/crytic/slither) | Análisis estático automático | `pip install slither-analyzer` |
| [Mythril](https://github.com/ConsenSys/mythril) | Análisis simbólico profundo | `pip install mythril` |
| [Tenderly](https://tenderly.co) | Simulación y debugging visual | Web / extensión |
| [Remix IDE](https://remix.ethereum.org) | IDE web para Solidity, testing rápido | Web |

---

## Plataformas de competencias y bounties

| Plataforma | Qué es | URL |
|---|---|---|
| Code4rena | Competencias de auditoría (más grande) | code4rena.com |
| Sherlock | Competencias estructuradas, bueno para empezar | sherlock.xyz |
| Immunefi | Bug bounties permanentes de protocolos | immunefi.com |
| HackenProof | Bug bounties alternativos | hackenproof.com |

**Estrategia de entrada:**
1. Auditar competencias cerradas primero (resultados públicos en Code4rena)
2. Leer qué encontraron otros auditores → intentar encontrarlo sin mirar
3. Cuando encuentres algo en competencia cerrada que no estaba reportado → listo para competir en vivo

---

## Investigadores on-chain a seguir

| Investigador | Foco | Dónde seguir |
|---|---|---|
| ZachXBT | Scams, hacks, laundering (casos de alto impacto) | Twitter: @zachxbt |
| SpecterAnalyst | Pump & dump coordinados, insiders | Twitter: @SpecterAnalyst |
| EmberCN | Wallets insiders, smart money tracking | Twitter: @EmberCN_ |
| Lookonchain | Ballenas, movimientos institucionales | Twitter: @lookonchain |
| Tayvano | Hacks DeFi, análisis técnico de exploits | Twitter: @tayvano_ |

**Regla de amplificación:**
- 1 investigador menciona → watchlist
- 2 coinciden → Bomb casi segura
- 3+ coinciden → convicción máxima

---

## Comunidades

| Comunidad | Plataforma | Para qué |
|---|---|---|
| Ethereum Security | Discord | Preguntas técnicas de seguridad |
| Code4rena | Discord | Anuncios de competencias, networking |
| Secureum | Discord | Bootcamp y study groups |
| DeFi Security Summit | YouTube | Talks de investigadores reales |

---

## Fuentes de noticias y alertas

| Fuente | Qué monitorear |
|---|---|
| Binance Square | Posts de sleuths, Foresight News — accesible sin login |
| Twitter/X | ZachXBT, SpecterAnalyst, EmberCN — alertas en tiempo real |
| Rekt.news | Post-mortems de hacks DeFi con análisis técnico |
| DeFiLlama | TVL, exploits, estadísticas de protocolos |
| Crypto Twitter → "Allegedly" feed | ZachXBT posts generalmente inician ahí |

---

## Referencias técnicas

| Recurso | Qué es |
|---|---|
| [SWC Registry](https://swcregistry.io) | Lista completa de vulnerabilidades de contratos con ejemplos |
| [EVM Codes](https://www.evm.codes) | Referencia de opcodes EVM |
| [Solidity Docs](https://docs.soliditylang.org) | Documentación oficial |
| [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) | Contratos de referencia seguros |
| [Ethereum Yellow Paper](https://ethereum.github.io/yellowpaper/paper.pdf) | Especificación técnica completa (avanzado) |

---

## Casos de estudio documentados

```
estudio/02-forensics-practica/casos/    ← tus propios casos analizados
docs/colaboracion/operaciones/activas/  ← operaciones activas con investigación (ej: LABUSDT)
docs/colaboracion/operaciones/historial/ ← operaciones cerradas con post-mortem
```

El mejor recurso es el caso LAB que ya investigamos:
→ `docs/colaboracion/operaciones/activas/LABUSDT-alpes.md`

Tiene: wallets insiders, splits coordinados, Tornado Cash, KuCoin funding divergence, análisis de fase, precedente RAVE.
Es un caso de estudio completo que podés usar como template para investigaciones futuras.
