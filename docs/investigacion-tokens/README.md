# Metodología de Investigación de Tokens

Investigamos para **decidir si operar y con qué estrategia** — no para entender el proyecto en abstracto.
El análisis técnico es la última capa, no la primera.

---

## Las 3 Capas (en orden obligatorio)

### CAPA 1 — Perfil del pump (~5 min)

```
□ ¿Cuánto subió y en cuánto tiempo?
  → <24h +100%: pump agresivo, distribución rápida
  → Semanas graduales: acumulación organizada, distribución más lenta

□ ¿Listing reciente en exchange grande? (Bitget, Bybit, OKX, Binance)
  → SÍ + <7 días: liquidez nueva entrando, pump puede sostenerse días
  → NO: pump más orgánico, reversión más predecible

□ ¿Market cap? (CoinGecko / CoinMarketCap)
  → <$50M micro cap: manipulable, reversiones violentas
  → $50M-$500M small cap: más predecible técnicamente
  → >$500M mid cap: necesita catalizador real para moverse

□ ¿El volumen es orgánico o concentrado?
  → Buscar en on-chain: pocos wallets con mucho volumen = coordinado
  → Volumen distribuido = FOMO orgánico

□ ¿Hay unlock de tokens próximo? (vesting de presale)
  → SÍ: presión vendedora adicional — shortear más agresivo
```

**Semáforo Capa 1:**
- 🟢 Pump sin listing reciente, micro cap, volumen concentrado → Mantis viable
- 🟡 Listing reciente <7 días → Mantis riesgoso, esperar más señales
- 🔴 Listing reciente + mid cap + volumen distribuido → no shortear

---

### CAPA 2 — Narrativa y comunidad (~10 min)

```
□ ¿Hay narrativa de sector activa?
  → AI, RWA, DePIN, Gaming, Meme — cada sector tiene ciclos distintos
  → Si el sector entero está en pump (ej. AI tokens todos subiendo)
    el token individual puede ignorar el técnico por días

□ ¿Twitter/X muestra comunidad genuina o bots/shills?
  → Pedir al usuario: capturas de últimos 10 tweets del proyecto oficial
  → Señales de comunidad genuina: debates técnicos, preguntas de uso
  → Señales de shill: solo "to the moon", reposts de precio, emojis

□ ¿Hay call channels activos empujando el token?
  → Call channels = grupos coordinados que compran y venden juntos
  → Si están activos: el pump puede extenderse artificialmente
  → Cuando el call channel "sale": caída violenta e inmediata

□ ¿El equipo postea activamente o silencio post-pump?
  → Equipo posteando durante el pump = narrativa sostenida
  → Silencio = pump sin respaldo, distribución pura
```

**Lo que pedimos al usuario cuando no tenemos acceso a Twitter:**
```
🔍 NECESITO QUE REVISES EN TWITTER/X:
  1. Buscá $[SÍMBOLO] — últimos tweets
  2. ¿El proyecto oficial está posteando?
  3. ¿Hay influencers grandes mencionándolo?
  4. ¿Los replies son de gente comprando o vendiendo?
  5. ¿Algún call channel lo está empujando?

  Pasame capturas o describí lo que ves — con eso puedo completar el análisis.
```

**Semáforo Capa 2:**
- 🟢 Sin narrativa de sector, equipo silencioso, sin call channels → Mantis viable
- 🟡 Narrativa presente pero equipo activo → distribución más lenta
- 🔴 Narrativa de sector fuerte + call channels activos + equipo posteando → no shortear aún

---

### CAPA 3 — Riesgo estructural (~5 min)

```
□ ¿Concentración de wallets?
  → On-chain: si top 10 wallets tienen >50% del supply = manipulable
  → "73 wallet clusters coordinados" (SKYAI) = pump organizado

□ ¿Funding sostenido o spike puntual?
  → Funding >0.15% por más de 4h → presión vendedora mecánica
  → Funding que sube y baja → mercado indeciso

□ ¿El proyecto tiene producto real o solo roadmap?
  → Producto en producción: comunidad no vende en pánico
  → Solo roadmap: venden al primer signo de debilidad

□ ¿Supply control risk?
  → Pocos wallets pueden mover el precio a voluntad
  → Si se detecta: el pump y la caída son decisiones, no mercado
```

---

## Veredicto para estrategia

| Perfil del token | Estrategia recomendada |
|---|---|
| Pump vacío, sin narrativa, micro cap | **Mantis** — entrada agresiva |
| Narrativa real pero funding >0.15% sostenido | **Mantis** — esperar RSI <45 antes de entrar |
| Listing reciente <7 días + narrativa activa | **Esperar** — puede sostenerse días |
| Call channels activos + equipo posteando | **No shortear** — distribución controlada |
| Mid cap + sector entero en pump | **No operar** — riesgo sistémico |

---

## Lección SKYAI (2026-05-05)

**Lo que falló:** entramos en SHORT basados solo en técnico (RSI, funding, vol).
**Lo que faltaba:** Capa 1 y 2 — listing en Bitget reciente + 73 wallet clusters coordinados + narrativa AI activa con Binance AI Pro como viento de cola.

**Resultado:** el precio ignoró el técnico por horas adicionales porque había coordinación organizada sosteniendo el pump.

**Regla derivada:** si hay listing reciente en exchange grande (<7 días) → no activar Mantis hasta que pasen al menos 48-72h del listing. El flujo de nueva liquidez puede sostener precios técnicamente "imposibles".
