# Smart Grid — Proceso de Reset

## Cuándo hacer un reset

- Cambio de universo de símbolos (ej. de 33 a 100 símbolos)
- Cambio de capital total del pool
- Cierre manual de todos los grids activos para empezar de cero

## Pasos obligatorios (en orden)

### 1. Cerrar posiciones abiertas en Binance (ANTES de tocar JSONs)

En la sub-cuenta de Smart Grid (SG_API_KEY):
- Cancelar todas las órdenes límite abiertas
- Cerrar todas las posiciones LONG/SHORT con MARKET
- Verificar en Binance que balance = totalUSD disponible sin posiciones

### 2. Resetear grids.json

```json
{}
```

El motor reinicializa todos los símbolos a IDLE al arrancar si no los encuentra en el JSON.

### 3. Resetear pool.json

```json
{
  "totalUSD": <capital total del pool>,
  "availableUSD": <mismo valor — todo disponible>,
  "allocated": {},
  "updatedAt": <Date.now()>
}
```

`totalUSD` debe coincidir con lo que hay en la sub-cuenta de Binance.

### 4. Build del motor

```bash
cd scripts/motor
npm run build
```

### 5. Restart

```bash
pm2 restart motor
```

### 6. Verificar

- En logs: `GridMonitorService` debe arrancar sin errores
- En UI `localhost:4322/smart-grids`: todos los símbolos en IDLE
- El scan diario de las **00:05 ART** abre los grids automáticamente según el régimen detectado

---

## Por qué la UI sigue mostrando grids viejos después de editar los JSONs

**El motor NO lee los JSONs en tiempo real.** Los carga en memoria al arrancar y trabaja
solo con esa copia RAM. La UI consulta el estado en memoria vía API REST del motor,
no los archivos directamente.

```
grids.json / pool.json
       ↓ (solo en startup)
   Motor RAM  ←→  UI (localhost:4322)
```

**Consecuencia:** editar un JSON mientras el motor está corriendo no tiene ningún efecto
visible hasta hacer `pm2 restart motor`. Es por eso que el orden importa:

1. Editar JSONs primero
2. Restart después → el motor carga el estado limpio desde disco
3. Recién entonces la UI refleja el estado real

---

## Archivos que NO se tocan en un reset de Smart Grid

| Archivo | Por qué |
|---------|---------|
| `capital-state.json` | Es del motor IC Matrix, sistema separado |
| `matrix-params.json` | Configuración IC Matrix |
| `trade-log.json` | Historial auditado — nunca borrar |
| `live-operations/matrix/` | Estado IC Matrix, no relacionado |
| `live-operations/colibri/` | Estado Colibrí, no relacionado |

---

## Nota sobre el stop dinámico

El stop usa la **Algo Order API** de Binance (`/fapi/v1/algoOrder` con `algoType: CONDITIONAL`).
El `algoId` se guarda en `grids.json` como `stopOrderId` por símbolo.
Si `stopOrderId` es `null` pero `stopPrice` no, el monitor vuelve a colocar el stop automáticamente
en el próximo ciclo de 15 minutos.
