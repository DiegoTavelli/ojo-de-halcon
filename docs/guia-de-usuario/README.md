# Guía de Usuario — Sistema Pilar 2 SMC+BB

## Frontend

```bash
cd binance-front
npm run dev
# → http://localhost:4321/pilar2-smart
```

El selector de símbolo carga el JSON correspondiente. El filtro de fechas (desde → hasta) filtra trades en el browser sin re-descargar — usarlo para explorar sub-períodos.

---

Backtest + populate en un comando

```bash
# Recomendado: todo el historial disponible (~4 años)
# Filtrar períodos, capital y leverage desde la UI — no hace falta re-correr
node scripts/backtesting/pilar2-direccional/experiments/pilar2-smc-bb-2026-04.cjs \
  --symbol=SOLUSDT --days=1460 --leverage=7 --capital=1000 --direction=BOTH --export --populate
```

Luego `F5` en el browser — datos actualizados.

**Opciones de período** (menos días = menos tiempo de descarga):

| Período                                 | Flag            | Tiempo estimado |
| ---------------------------------------- | --------------- | --------------- |
| 1 año — período actual validado       | `--days=365`  | ~3 min          |
| 2 años — incluye recuperación 2024    | `--days=730`  | ~6 min          |
| 3 años — incluye bull run + bear 2022  | `--days=1095` | ~10 min         |
| 4 años — ciclo completo ✓ recomendado | `--days=1460` | ~18 min         |

### Flags disponibles

| Flag                     | Default     | Descripción                                                  |
| ------------------------ | ----------- | ------------------------------------------------------------- |
| `--symbol=ADAUSDT`     | SOLUSDT     | Par a testear                                                 |
| `--days=1460`          | 365         | Días de historia                                             |
| `--capital=1000`       | 1000        | Capital fijo por trade (USD) — ajustable en UI sin re-correr |
| `--leverage=10`        | 7           | Leverage base                                                 |
| `--direction=SHORT`    | BOTH        | SHORT · LONG · BOTH                                         |
| `--tp=4 --sl=2`        | 4 / 2       | Take Profit / Stop Loss %                                     |
| `--to=2026-01-01`      | hoy         | Fecha de fin del backtest                                     |
| `--export`             | off         | Exporta JSON al frontend                                      |
| `--populate`           | off         | Encadena populate automáticamente                            |
| `--no-max-time`        | off         | Sin límite 24h —**empeora el modelo**                 |
| `--ts-act=2 --ts-cb=2` | desactivado | Trailing Stop —**no mejora el modelo**                 |

### Agregar símbolo al selector del frontend

1. Correr backtest con `--symbol=NUEVO --export --populate`
2. Agregar en `binance-front/src/components/SmartChart/index.astro`:
   ```html
   <option value="NUEVOUSDT">NUEVO / USDT</option>
   ```
3. Recargar browser.

---

## Levantar el sistema completo (Motor + Detector)

El sistema usa **PM2** para manejar ambos procesos juntos — se reinician solos si se caen.

### Primera vez

```powershell
npm install -g pm2
```

### Arrancar todo

```powershell
pm2 start ecosystem.config.cjs
```

Levanta motor (puerto 7331) y detector (SOLUSDT, cada 5min) en background. Podés cerrar la terminal — los procesos siguen vivos.

### Ver logs en vivo

```powershell
pm2 logs --lines 5
```

Muestra ambos procesos (motor + detector) en stream vivo. El `--lines 5` reduce el historial inicial y queda esperando nuevas líneas. `Ctrl+C` sale sin matar los procesos.

### Comandos útiles

```powershell
pm2 status          # estado de ambos procesos
pm2 restart all     # reiniciar (ej: después de npm run build en el motor)
pm2 stop all        # parar todo
pm2 logs motor      # últimas líneas del motor
pm2 logs detector   # últimas líneas del detector
```

### Cambiar símbolo del detector

Editar `ecosystem.config.cjs` → campo `args` del detector → `pm2 restart detector`.

---

## Detector en vivo (sin PM2)

```bash
node scripts/monitor/detector-v2.cjs --symbol=SOLUSDT              # continuo (cada 5min)
node scripts/monitor/detector-v2.cjs --symbol=SOLUSDT --mode=once  # one-shot
```

---

## Monitor post-entrada

```bash
node scripts/monitor/monitor-v2.cjs \
  --symbol=SOLUSDT --side=SHORT \
  --entry=152.30 --sl=155.37 --tp=145.41 \
  --capital=200 --leverage=7 \
  --ob-high=151.20 --ob-low=150.10 \
  --choch=153.50 --rsi-entry=74.2
```

---

## Flujo completo de una sesión

```
1. Backtest  →  --days=1460 --export --populate  (una vez, o al actualizar datos)
2. Frontend  →  npm run dev  →  /pilar2-smart  →  F5
3. Explorar  →  filtro de fechas en UI para analizar sub-períodos
4. Detector  →  detector-v2.cjs --symbol=SOLUSDT
5. Señal detectada → Claude evalúa → ENTRAR/SKIP
6. Si ENTRAR → ejecutar en Binance + lanzar monitor-v2.cjs
7. Alerta 24h → si no llegó al TP → cerrar manual
```

---

## Resultados modelo consolidado

|                                       | 1 año (2025–2026) | 4 años (2022–2026) |
| ------------------------------------- | ------------------- | -------------------- |
| Trades Claude aprobados               | 110 / 336           | 422 / 1494           |
| Win rate                              | **50.0%**     | 40.1%                |
| PnL ($200 cap, 7x) |**+$1,387** | +$2,733             |                      |
| PnL a 10x                             | ~+$1,981 | ~+$3,904 |                      |
| PnL a 15x                             | ~+$2,972 | ~+$5,857 |                      |

> El modelo está optimizado para el mercado actual (lateralización bajista 2025–2026). El WR más alto en 1 año refleja que las reglas Claude fueron calibradas en ese período.

→ Referencia completa: `docs/modelos/pilar2-smc-bb.md`
