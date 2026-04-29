# Claude como Agente de Trading — Guía de Usuario

> Referencia práctica para operar el sistema completo.
> **Convención:** 🧑 = lo hace el usuario · 🤖 = lo hace Claude automáticamente

---

## Lo que hace el usuario — resumen completo

Solo hay **4 pasos manuales** para arrancar una sesión. El resto lo hace Claude solo.

```
🧑 PASO 1 — Hablar con Claude: "quiero operar SOLUSDT, $100 por trade, 7x"
            Claude define la estrategia y configura session_config.json

🧑 PASO 2 — Abrir terminal A → pegar el comando del motor que Claude te da
🧑 PASO 3 — Abrir terminal B → pegar el comando del detector que Claude te da
🧑 PASO 4 — Escribir /loop en el chat de Claude Code

→ A partir de ahí Claude monitorea, evalúa, ejecuta y hace seguimiento sin intervención.
→ Solo te avisa cuando hay señal o alerta que requiera tu atención.
```

Durante la sesión, el usuario solo interviene si:
- Quiere **cambiar el símbolo o configuración** → editar `session_config.json` o decirle a Claude
- Quiere **detener el sistema** → Ctrl+C en las terminales, o pedir a Claude que pare
- Claude **le pregunta algo** (casos raros: confirmación en producción ante duda)

---

## Arranque paso a paso

### 🧑 Paso 1 — Hablar con Claude (él configura todo)

Decirle a Claude en el chat algo como:

> "Quiero operar SOLUSDT hoy, capital $100 por trade, leverage 7x, ambas direcciones"

Claude define la estrategia, actualiza `session_config.json` y confirma el entorno (testnet o producción). **El usuario no toca ningún archivo.**

Si hay que cambiar de entorno, Claude corre el comando y te pide que recargues VS Code:
**Ctrl+Shift+P → "Developer: Reload Window"**

---

### 🧑 Paso 2 — Terminal A → Motor

Abrir una terminal en la carpeta del proyecto. Usar el comando según el entorno acordado con Claude:

**Testnet** (dinero ficticio):
```bash
cd "d:\PROGRAMACION\binance bot\binance-mcp" && BINANCE_ENV=testnet node scripts/motor/dist/main 2>&1 | tee scripts/motor/motor.log
```

**Producción** (dinero real ⚠️):
```bash
cd "d:\PROGRAMACION\binance bot\binance-mcp" && node scripts/motor/dist/main 2>&1 | tee scripts/motor/motor.log
```

Señal de éxito:
```
[SERVER] Motor corriendo — http://localhost:7331
```

Dejar esta terminal abierta toda la sesión.

---

### 🧑 Paso 3 — Terminal B → Detector

Abrir otra terminal. Reemplazar `SOLUSDT` por el par acordado con Claude (el resto del comando no cambia):

```bash
cd "d:\PROGRAMACION\binance bot\binance-mcp" && node scripts/monitor/detector-v2.cjs --symbol=SOLUSDT
```

Señal de éxito — ticks cada 5 minutos:
```
[2026-04-29 17:00:02] SOLUSDT — score=2 — sin setup
```

Dejar esta terminal abierta toda la sesión.

---

### 🧑 Paso 4 — Activar Claude en el chat

En el chat de Claude Code, escribir exactamente:

```
/loop Chequeá http://localhost:7331/signal/pending via curl. Si la respuesta contiene "signal" (hay señal pendiente), reportá el contenido completo y decí "SEÑAL DETECTADA" en negrita. Si no hay señal, simplemente decí "[TICK] sin señal — HH:MM" y volvé a chequear en 5 minutos.
```

A partir de ese momento Claude monitorea de forma autónoma.
Cada 5 minutos verás un tick en el chat. Cuando haya señal, Claude te avisa y actúa.

---

## Qué pasa a partir de ahí — flujo automático

### 🤖 Cuando hay señal

Claude recibe el alert del motor, evalúa el snapshot y decide en este orden:

**1. Vetos inmediatos** — si aplica alguno, SKIP sin análisis adicional:

| Condición | Motivo |
|---|---|
| Hora UTC en `veto_hours_utc` | Baja liquidez |
| Score < mínimo configurado | Modelo no valida |
| BTC funding < 0 en SHORT | Sin combustible para squeeze |
| Direction ≠ bias de sesión | Sesgo de sesión en contra |
| BTC 4h en contra + sin CHoCH | Macro adversa sin confirmación local |

**2. Checklist de calidad** — cuántos checks del lado correcto:

SHORT (necesita ≥5): BB toca banda superior · RSI 15m ≥70 · mecha de rechazo · SMC BEARISH · CHoCH BEARISH · Order Block · BTC funding >0.005% · OI delta negativo · BTC 4h BEARISH

LONG (necesita ≥5): BB toca banda inferior · RSI 15m ≤30 · mecha de soporte · SMC BULLISH · CHoCH BULLISH · Order Block demanda · BTC funding ≥0 · BTC 4h BULLISH

**3. Decisión:**
- **ENTRAR** → Claude ejecuta la orden inmediatamente (ver abajo)
- **SKIP** → Claude explica por qué no entró
- **ESPERAR** → setup en formación, Claude sigue monitoreando cada 30s

---

### 🤖 Ejecución de la orden (cuando Claude decide ENTRAR)

Claude manda la decisión al motor. El motor ejecuta en Binance sin intervención:

1. Fija leverage + margin ISOLATED en el par
2. Orden MARKET → fill confirmado
3. SL automático via AlgoOrder API (producción)
4. TP automático via AlgoOrder API (producción)
5. Lanza monitor-v2.cjs para vigiar la posición

Claude te reporta en el chat:
```
✅ FILLED — SOLUSDT SHORT qty=12 @ $152.30
   SL: $155.37 (+2%) | TP: $145.41 (-4%)
   Monitor lanzado — te aviso ante cualquier alerta de estructura.
```

**No hay que hacer nada.** El sistema está en modo autónomo hasta que llegue una alerta.

---

### 🤖 Seguimiento post-entrada

El monitor corre cada 5 min y dispara alertas cuando detecta:

| Alerta | Qué pasó | Qué hace Claude |
|---|---|---|
| `OB_BROKEN` | Precio cerró más allá del Order Block | Verifica y cierra si la tesis está rota |
| `RSI_BOUNCE` | RSI rebotó fuerte cerca del SL | Evalúa cierre anticipado |
| `CHOCH_FLIP` | Nuevo pivot contrario al trade | Cierre inmediato (sin ganancia) o mueve SL a BE (con profit) |
| `PROFIT_EXIT` | Llegó al TP | Registra resultado, evalúa nuevo setup |
| `LOSS_EXIT` | Llegó al SL | Registra resultado, pausa 1h ese par |

Las alertas llegan al chat de Claude automáticamente. Claude actúa y te reporta.

**Regla clave:**
> Dejar correr el sistema. Claude no cierra por intuición — solo actúa ante alertas de estructura o cuando el precio llega al SL/TP.

---

## Cuándo sí interviene el usuario

Solo en estos casos el sistema te necesita:

| Situación | Qué hacer |
|---|---|
| Querés cambiar el par del día | Editar `session_config.json` → `symbol` → decirle a Claude "reiniciá con LINKUSDT" |
| Querés cambiar capital o leverage | Editar `session_config.json` o decirle a Claude que lo cambie vía `/session` |
| Querés parar el sistema | Ctrl+C en las dos terminales |
| Querés el resumen del día | Decirle a Claude "dame el resumen de hoy" |
| Motor no arranca (puerto ocupado) | `npx kill-port 7331` en cualquier terminal, luego relanzar el motor |

---

## Cierre de sesión

Cuando querés terminar el día:

1. Decirle a Claude en el chat: **"cerrá la sesión"**
2. Claude reporta: señales del día, entradas, resultado neto, evaluación del modelo
3. Ctrl+C en terminal A (motor) y terminal B (detector)

---

## Diferencias testnet vs producción

| Aspecto | Testnet | Producción |
|---|---|---|
| Endpoint Binance | testnet.binancefuture.com | fapi.binance.com |
| Dinero | ~$5,000 USDT ficticio | Balance real |
| SL/TP automático | No disponible (limitación de Binance) | Sí — AlgoOrder API |
| Cómo verificar cuál está activo | Decirle a Claude "en qué entorno estamos" | ídem |

---

## Troubleshooting rápido

**Motor no arranca — "puerto en uso":**
```bash
npx kill-port 7331
```
Luego relanzar el Paso 2.

**Claude no muestra ticks — loop parado:**
Volver a escribir el `/loop` del Paso 4 en el chat.

**Señal detectada pero Claude no actúa:**
Verificar que el motor siga corriendo en la terminal A.

**Error de margen insuficiente:**
Reducir `capital_per_trade` en `session_config.json`.

---

→ Lógica interna del agente: [docs/modelos/claude-agente-operaciones.md](../modelos/claude-agente-operaciones.md)
→ Protocolo operativo completo: [docs/protocolo-operativo/README.md](../protocolo-operativo/README.md)
