# Elder Triple Screen — S2 para IC Matrix: Por qué es timing, no filtro

> Documento de síntesis para el Dual RSI System del IC Matrix.
> Para el Triple Screen completo (Colibrí), ver:
> [`docs/arquitectura/colibri/indicadores/elder-triple-screen.md`](../colibri/indicadores/elder-triple-screen.md)

---

## La pregunta correcta que hace S2

En el diseño original de Elder (1986), S2 responde una sola pregunta:

> **"¿Cuándo terminó la corrección dentro de la ola?"**

No "¿debería operar?". No "¿la dirección es correcta?". Eso lo responde S1.
S2 responde CUÁNDO el retroceso de la ola terminó y es momento de que S3 entre.

Esa distinción cambia todo lo que hagamos con S2.

---

## Force Index(2) — el oscilador S2 original de Elder

Elder usó FI(2) = EMA(2, Volumen × ΔPrecio) en el timeframe medio.

**Mecánica en downtrend (SHORT context):**
```
El precio rebota (retroceso alcista dentro del bajista):
  FI(2) sube → cruza a positivo → retroceso en curso

El retroceso termina:
  FI(2) vuelve a cruzar cero hacia abajo → VENTANA ABIERTA para S3
```

No es un gate. Es un detector de timing: "la presión compradora del rebote se agotó.
Ahora el precio puede reanudar la bajada. S3 puede buscar entrada SHORT."

---

## RSI FS 1h = Force Index(2) sin volumen

El RSI Failure Swing en 1h detecta lo mismo que el FI(2) pero desde el prisma
de la forma del RSI en lugar del volumen × precio:

```
Force Index(2):
  presión compradora del rebote cayendo → FI(2) cruza debajo de cero
  = volumen × ΔPrecio ya no empuja hacia arriba

RSI FS 1h:
  el RSI en el rebote no alcanza un nuevo máximo → breach del trough
  = el momentum del rebote se agotó sin confirmar la fuerza previa
```

Son dos lecturas del mismo fenómeno. Elder mismo confirmó que RSI, Stochastic,
Momentum o Williams %R "work equally well" como alternativas al Force Index en S2.

**Por qué elegimos RSI sobre Force Index para cripto:**
El volumen en futuros perpetuos tiene contaminación estructural de los resets de
funding cada 4h. Los spikes de volumen en esos momentos son ruido, no señal.
El RSI FS trabaja solo con precio, eliminando esa fuente de ruido.
Para una comparación futura, ver el instrumento Force Index(2) en
[`tsi-blau-ci-adx-s2-context.md`](./tsi-blau-ci-adx-s2-context.md).

---

## La ventana: duración, calidad e invalidación

A diferencia del sistema original (que detecta un solo punto de entrada),
en IC Matrix S2 genera una **ventana** con duración medida.

### Apertura (breach del FS 1h)

El breach es el punto exacto en que la ola mostró agotamiento confirma.
Es el equivalente al "FI(2) cruza cero" de Elder.

```
SHORT — condición de apertura de ventana:
  1. Pico RSI 1h ≥ 60 (momentum de ola fuerte)
  2. Drop ≥ 5pp (inicio de debilitamiento visible)
  3. Trough local (el RSI tiene mínimo relativo debajo del pico)
  4. Breach: RSI cae debajo del trough → VENTANA ABIERTA
```

### Duración y frescura

Una ventana recién abierta (< 2h) es la de mayor calidad.
El precio aún está cerca del nivel donde la ola se agotó.
Pasadas 6-8h, la ola puede haber reanudado su movimiento o el contexto cambió.

`horasActiva` es la variable de frescura. S3 la usa para calibrar confianza.

### Invalidación

La ventana cierra cuando:
- RSI 1h recupera y hace nuevo máximo ≥ pico anterior → la "ola" no fue exhaustion, fue rebote
- Tiempo máximo expirado (a definir empíricamente — inicialmente 8h)
- Opcionalmente: CHoCH estructura de precio en 1h (nuevo higher high en SHORT)

---

## Cómo S2 informa a S3 (no lo veta)

El output de S2 no es "permitido/bloqueado". Es un estado con calidad medida:

```typescript
interface S2Window {
  dir: 'SHORT' | 'LONG';
  breachTs: number;       // timestamp exacto del breach
  invalidTs: number;      // timestamp de expiración
  m1Rsi1h: number;        // RSI del pico (más alto → señal más fuerte)
  dropPp: number;         // caída desde pico hasta trough
  horasActiva: number;    // frescura al momento de la señal S3
  // contexto al momento del breach:
  ciRegime1h?: string;    // 'TRENDING' | 'GRIS' | 'CHOPPY'
  tsiState?: string;      // TSI ya bajando ('confirmado') o no ('parcial')
  ciRegime4h?: string;    // contexto macro
}
```

S3 ajusta su comportamiento según ese estado:
- Ventana fuerte + fresca + TSI confirmado → acepta M1A, considera RR más alto
- Ventana moderada → acepta M1A o CIMA, RR estándar
- Sin ventana → solo CIMA (lateralización pura), RR base

---

## Diferencia con el uso de S1/S2 en Colibrí

En Colibrí, S2 (CI+ADX) selecciona QUÉ ESTRATEGIA activar (BB_DUAL vs T1+ET).
Es un selector de modo, no un detector de timing.

En IC Matrix, S2 (RSI FS 1h) detecta CUÁNDO la ola agotó el retroceso.
Es un detector de timing, que es el rol original de Elder.

Son dos usos distintos del mismo principio arquitectónico. IC Matrix recupera
el diseño original de Elder para la capa S2 mientras Colibrí lo extiende.

---

## La innovación del Dual RSI System

Lo que ninguna implementación estándar del Triple Screen hace:

1. **Ventana con calidad medida** — no "señal puntual" sino "estado con intensidad"
2. **Fresh RSI 1h** — S2 se entera del breach en el mismo bar, no en el siguiente cierre
3. **S3 adapta su comportamiento** — la calidad de S2 cambia qué acepta S3 y con qué RR
4. **Contexto sin veto** — CI/ADX informan la ventana sin bloquear S3

*Documentado: 2026-07-02*
