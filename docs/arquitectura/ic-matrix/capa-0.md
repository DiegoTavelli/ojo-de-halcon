# Capa 0 — IC Matrix 4h

## Estado: SELLADA ✅

**Fecha de validación:** 2026-06-04  
**Script de referencia:** `scripts/backtesting/pilar2-direccional/ema-bb-compare/ic-matrix-capa0-capa1-seal.cjs`

---

## Señal base

```
Condición: BTC S1=BEAR + Alt S2=NEUTRAL
IC   = -0.60
ICIR = 4.36
N    = 7139 observaciones (5.7 años)
```

S1 y S2 se calculan con la misma fórmula:
```
EMA13 slope bajando (ema13[i] < ema13[i-1])
AND MACD histogram bajando (hist[i] < hist[i-1])
→ BEAR

EMA13 slope subiendo AND MACD hist subiendo → BULL
Cualquier otra combinación → NEUTRAL
```

---

## Qué abre la Capa 0

Al cierre de cada vela 4h con BTC S1=BEAR + Alt S2=NEUTRAL:
- Se abre una **ventana SHORT de 4h**
- La ventana está activa hasta el próximo cierre 4h
- Las Capas 1 y 2 operan dentro de esta ventana

---

## Distribución del movimiento intra-ventana (MAE/MFE)

Dato clave para el timing de entrada (Sweeney 1997):

```
H1: -0.32% (32% del movimiento total)
H2: -0.69% (68% del movimiento total — bulk del movimiento)
H4: -1.02% (100%)

MAE >0.5% en H1: 55% de las señales tienen spike adverso en la primera hora
MFE en H4: 55% de las señales ganadoras consolidan en H3-H4
```

**Implicación:** el movimiento real ocurre en H2-H3. Una entrada prematura en H1
incurre en el MAE sin haber esperado la distribución del 1h.

---

## Por qué S1=BULL destruye el edge en alts

Cuando BTC S1=BULL (EMA13 + MACD 1h alcistas), el IC SHORT en alts:
```
BTC S1=BULL → IC SHORT alts = -0.24 a -0.42  ← edge destruido
BTC S1=BEAR → IC SHORT alts = -0.47 ICIR=3.47  ← edge preservado
```

Velocidad de reversión tras flip BTC BEAR→BULL:
```
+1h: alts suben +0.5% en promedio
+4h: alts suben +1.6% en promedio
```

---

## LPSY descartado para IC Matrix

Wyckoff LPSY (Last Point of Supply) usa VSA: vol<0.7 + CLV<-0.2.
**El mismo patrón aparece en absorciones (compra institucional silenciosa).**

Datos confirmados:
```
Reversiones (h4>0):   vol<0.7 en 22.9% de observaciones
Continuaciones (WR):  vol<0.7 en 28.6% de observaciones
```

Diferencia estadísticamente insignificante → LPSY no puede distinguir
absorción de agotamiento sin validación de estructura 1h.

**LPSY permanece disponible para Colibrí BB puro (sin IC Matrix).**

---

## Zona M1/M2 vs zona LPSY

| Zona | N | WR | IC | MAE>0.5% | Reversiones |
|---|---|---|---|---|---|
| M1/M2 (RSI 1h 45-65) | 2727 | 67.2% | 0.344 | 57.4% | 19.7% |
| LPSY (RSI 1h <42) | 1581 | 55.9% | 0.117 | 65.6% | 27.2% |

+11.3pp WR y +7.5pp menos reversiones a favor de M1/M2.

---

## Sello Capa 0

```
✅ BTC S1=BEAR + Alt S2=NEUTRAL → IC=-0.60, ICIR=4.36
✅ LPSY descartado para IC Matrix (indistinguible de absorción)
✅ M1/M2 como únicos mecanismos de entrada (implican estructura 1h correcta)
✅ Ventana 4h define el contexto — Capa 1 valida en tiempo real dentro de ella
```
