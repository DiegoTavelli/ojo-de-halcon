# ðŸ’£ Bomb â€” SHORT en colapso inevitable, sin SL, hold de meses

Estrategia de convicciÃ³n mÃ¡xima en tokens con perfil pump/dump confirmado.
Entra desde el ATH con capital acotado, sin stop loss, apalancado para maximizar
el colapso hacia casi cero. La liquidaciÃ³n es el Ãºnico lÃ­mite â€” y estÃ¡ calculada
para que ningÃºn spike falso la alcance.

**Alpes:** tiene SL, 3x, capital conservador, horizonte semanas.
**Bomb:** sin SL, 5x, capital que aceptÃ¡s perder entero, horizonte meses.

La entrada perfecta reemplaza al SL. Si el anÃ¡lisis fue correcto, no hay spike
que llegue a la liquidaciÃ³n. Si el anÃ¡lisis falla, perdÃ©s el capital de la bomba â€” nada mÃ¡s.

---

## FilosofÃ­a

Los tokens pump/dump sin fundamento real vuelven a cerca de cero.
No en dÃ­as â€” a veces en semanas o meses â€” pero vuelven.

El SL en estas coins es un regalo al market maker:
los spikes falsos post-ATH estÃ¡n diseÃ±ados para cazar stops.
Sin SL, esos spikes no te sacan â€” solo fluctÃºan contra vos un rato y bajan solos.

La clave: **entrar desde arriba, con el ATH ya confirmado, y esperar.**

---

## Diferencia con Alpes

| Variable | Alpes | Bomb |
|---|---|---|
| SL | ATH Ã— 1.025 (inamovible) | Sin SL |
| Leverage | 3x | 5x |
| Capital | $100 fijo | $150-300 (lo que aceptÃ¡s perder) |
| LiquidaciÃ³n | No es el plan | Es el worst case calculado |
| Horizonte | Semanas | Meses |
| GestiÃ³n | Pasiva con SL | 100% pasiva â€” no tocar |
| Segunda entrada | No contemplada | SÃ­ â€” si hay nuevo ATH |

---

## MatemÃ¡tica base

### FÃ³rmula correcta PnL â€” SHORT futures

```
PASO 1 â€” Calcular qty:
  notional = margen Ã— leverage
  qty      = notional / entry_price

PASO 2 â€” Calcular PnL:
  PnL = qty Ã— (entry_price - exit_price)

PASO 3 â€” Calcular ROI:
  ROI% = PnL / margen Ã— 100
```

**Ejemplo con nÃºmeros limpios:**
```
Margen:    $800  |  Leverage: 7x  |  Entry: $2.40  |  TP: $0.50

notional = $800 Ã— 7       = $5,600
qty      = $5,600 / $2.40 = 2,333 LAB
PnL      = 2,333 Ã— ($2.40 - $0.50) = 2,333 Ã— $1.90 = $4,433
ROI      = $4,433 / $800  = 554%
```

**Regla crÃ­tica â€” margen agregado NO aumenta qty:**
```
Si abrÃ­s con $400 margen â†’ qty fija para siempre
Si despuÃ©s agregÃ¡s $400 mÃ¡s (cross) para no liquidar:
  â†’ La qty NO cambia
  â†’ La ganancia potencial NO cambia
  â†’ Solo alejÃ¡s la liquidaciÃ³n
  â†’ El margen visible sube pero el PnL mÃ¡ximo es el mismo

LecciÃ³n LAB 2026-05-08:
  AbriÃ³ con $447 margen â†’ qty 1,296 LAB â†’ PnL mÃ¡ximo $3,128
  AgregÃ³ $333 extra cross â†’ margen visible $780
  Ganancia a TP $0.50 = $2,481 (sobre qty original, no sobre $780)
  Si hubiera abierto con $800 desde el inicio en entry correcto:
  qty = 2,333 â†’ ganancia a $0.50 = $4,433
```

**Tope absoluto de ganancia en SHORT:**
```
El precio no puede ir debajo de $0, entonces:
  PnL mÃ¡ximo = qty Ã— entry_price  (si token va a $0)

  Con $800 margen Ã— 7x a entry $2.40:
  MÃ¡ximo = 2,333 Ã— $2.40 = $5,600 (si va a $0)
```

**Tabla rÃ¡pida â€” $800 margen, 7x, entry $2.40:**
```
Exit price   PnL        ROI
â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
$4.00        -$3,733    -467%  (pÃ©rdida)
$2.40         $0         0%   (breakeven)
$1.50        +$2,100   +262%
$1.00        +$3,267   +408%
$0.50        +$4,433   +554%
$0.20        +$5,133   +642%
$0.00        +$5,600   +700%  (mÃ¡ximo teÃ³rico)
```

---

### Leverage vs distancia a liquidaciÃ³n (SHORT)

`liq â‰ˆ entry Ã— (1 + 1/leverage)`

| Leverage | Liq desde entry | Aguanta spike de |
|---|---|---|
| 3x | +33% | âœ… muy seguro |
| **5x** | **+20%** | **âœ… sweet spot** |
| 7x | +14% | âš ï¸ ajustado para coins volÃ¡tiles |
| 10x | +10% | ðŸ”´ spike de una vela puede liquidar |

**5x es el sweet spot de Bomb:** liq ~20% arriba, ganancia ~5-10x sobre el margen.

En coins pumpeadas los spikes falsos post-ATH son de 15-25%.
Con 5x y entrada cercana al ATH, la liq queda por encima del ATH mismo â†’ imposible de alcanzar sin un pump nuevo real.

### PnL esperado por bomba

```
Capital:   $200 margen
Leverage:  5x
Notional:  $1,000

Si el token colapsa -70% (entry â†’ TP):   $700 ganancia  (+350% ROI)
Si el token colapsa -95% (entry â†’ ~$0):  $950 ganancia  (+475% ROI)
Si liquidaciÃ³n (worst case):             -$200
```

### Para apuntar a $2,000 de ganancia

```
Con movimiento de -95% (colapso total):
  notional_necesario = $2,000 / 0.95 = $2,105
  margen necesario   = $2,105 / 5    = $421 margen

Con movimiento de -70%:
  margen necesario = $2,000 / (0.70 Ã— 5) = $571 margen

â†’ Con $200 por bomba, el mÃ¡ximo realista es ~$700-950 por entrada.
  Para llegar a $2,000: necesitÃ¡s dos bombas, o $400+ de margen.
```

---

## La segunda bomba â€” el edge real

Si el token hace un **nuevo ATH despuÃ©s del primero**, es una segunda entrada con ventaja:

- SabÃ©s que el ATH anterior ($X) fue resistencia confirmada
- El nuevo ATH ($X+Y) estÃ¡ aÃºn mÃ¡s sobreextendido
- EntrÃ¡s con el mismo capital, desde mÃ¡s arriba, con mÃ¡s recorrido al colapso

```
Ejemplo LAB:
  ATH1: $4.95  â†’ primera bomba
  Si hubiera hecho ATH2: $6.50 â†’ segunda bomba desde ahÃ­
  Colapsando a $0.20:
    Bomba 1: $1,000 notional Ã— 95.9% = $959
    Bomba 2: $1,000 notional Ã— 96.9% = $969
    Total:   ~$1,928 con $400 invertidos
```

**Regla:** la segunda bomba solo se pone si el precio **supera el ATH anterior**.
Si rebota hacia el ATH sin superarlo â†’ no es seÃ±al, es ruido.

---

## Condiciones de entrada â€” quÃ© confirma el ATH

NecesitÃ¡s **al menos 4 de estas 6 seÃ±ales** para considerar que el ATH es el techo real:

```
â–¡ Catalizador ya ejecutado (app lanzada, listing live, anuncio publicado)
â–¡ Volumen de la vela del pico = mÃ¡ximo del token en ese ciclo
â–¡ Funding >0.05% por 2+ perÃ­odos consecutivos desde el pico
â–¡ RSI 1h >75 en el pico (sobrecompra confirmada)
â–¡ CaÃ­da inmediata post-pico >10% en menos de 2 velas 4h
â–¡ Insider selling on-chain detectado (EmberCN, Lookonchain)
```

La seÃ±al mÃ¡s poderosa: caÃ­da >10% post-pico en 2 velas 4h.
Eso confirma que el mercado rechazÃ³ ese nivel â€” el ATH ya fue.

**CuÃ¡ndo NO entrar (aunque parezca buen momento):**
```
âœ— Listing en exchange grande <48h del pump â€” puede haber liquidez nueva
âœ— Call channels activos coordinando el precio
âœ— Funding todavÃ­a subiendo â€” el pump puede continuar
âœ— Sin vela de rechazo clara en el ATH
```

---

## Entrada â€” mecÃ¡nica exacta

```
Tipo:      SHORT MARKET en confirmaciÃ³n, o LIMIT en primer rebote post-ATH
Capital:   $150-300 por bomba (fijo â€” lo que aceptÃ¡s perder)
Leverage:  5x (ISOLATED â€” nunca cross)
SL:        NO
TP:        entry Ã— 0.05 a 0.30 segÃºn perfil del token
           â†’ Token con producto real: entry Ã— 0.25 (-75%)
           â†’ Meme puro sin fundamento: entry Ã— 0.05 (-95%)
Liq:       se calcula automÃ¡tico â€” verificar que quede >15% sobre el ATH
```

**VerificaciÃ³n antes de entrar:**
```
liq_estimada = entry Ã— 1.20   (aproximaciÃ³n 5x)
Â¿liq > ATH Ã— 1.10?
  SÃ â†’ entrada segura, ningÃºn spike falso alcanza la liq
  NO â†’ reducir leverage o esperar entrada mÃ¡s baja
```

---

## Hold â€” protocolo de no-intervenciÃ³n

Una vez puesta la bomba:

```
â–¡ No mover el TP
â–¡ No agregar margen si va en contra (dilata la pÃ©rdida, no la evita)
â–¡ No cerrar en rebotes intermedios del -20%, -30%, -40%
â–¡ RevisiÃ³n: cada 2 semanas, no cada dÃ­a
â–¡ La Ãºnica acciÃ³n vÃ¡lida mid-trade: agregar segunda bomba si hay nuevo ATH
```

**CuÃ¡ndo sÃ­ cerrar antes del TP:**
- Catalizador nuevo real confirmado (listing Binance, partnership tier-1, producto en producciÃ³n real)
- Con las 3 capas de investigaciÃ³n â†’ si la tesis cambiÃ³ estructuralmente

---

## ZachXBT como seÃ±al de entrada â€” pipeline de detecciÃ³n

ZachXBT es un investigador on-chain independiente con historial documentado de exponer
manipulaciÃ³n coordinada en tokens. Sus investigaciones tienen correlaciÃ³n directa con colapsos
de precio â€” lo que lo convierte en una de las seÃ±ales de entrada mÃ¡s poderosas para Bomb.

### Historial verificado

| Token | Nivel acusaciÃ³n | Colapso | Tiempo |
|---|---|---|---|
| RAVE | Founder + bounty $25K | **-95%** | 48 horas |
| WLD (Worldcoin) | "biggest scam of bull run" | **-97.9%** | meses |
| SIREN | Flaggeado + supply concentrado | **-93%** | semanas |
| SPC | CuestionÃ³ listing + wallets | **-88%** | 1 hora |
| LAB | Founder nombrado + bounty $10K | en curso | â€” |

### Niveles de acusaciÃ³n â€” no todas son iguales

```
Nivel 1 â€” wallets sospechosas, sin nombre de founder
  â†’ CaÃ­da probable pero lenta. Esperar mÃ¡s seÃ±ales antes de entrar.

Nivel 2 â€” proyecto identificado + bounty + exchanges alertados
  â†’ CaÃ­da casi segura en semanas. Agregar a watchlist Bomb.
  â†’ Esperar ATH confirmado post-acusaciÃ³n para entrar.

Nivel 3 â€” founder nombrado + silencio del equipo + bounty
  â†’ Colapso garantizado, cuestiÃ³n de tiempo.
  â†’ Entrada Bomb en cuanto el ATH estÃ© confirmado.
  â†’ MÃ¡xima convicciÃ³n â€” hold sin monitoreo activo.
```

### Otros investigadores on-chain — amplificar la señal

ZachXBT no es el único. Hay un ecosistema de sleuths (detectives on-chain independientes que
rastrean wallets, flujos y manipulación en blockchain). Cuando varios coinciden en el mismo token,
la convicción sube considerablemente.

| Investigador | Foco | Dónde seguir |
|---|---|---|
| **ZachXBT** | Manipulación CEX, founders nombrados, bounties | @zachxbt en X |
| **SpecterAnalyst** | Supply concentrado, rol de exchanges en pumps | @SpecterAnalyst en X |
| **EmberCN** | Wallets insider on-chain, profit tracking | @EmberCN_ en X |
| **Lookonchain** | Movimientos de wallets grandes, depósitos a CEX | @lookonchain en X |

**Regla de amplificación:**
```
1 sleuth flaggea     →  agregar a watchlist, esperar más señales
2 sleuths coinciden  →  clasificar Nivel 2, priorizar investigación
3+ o medios cubren   →  Nivel 3, entrada Bomb en cuanto confirme ATH
```

Caso LAB: ZachXBT + SpecterAnalyst + EmberCN coincidieron → máxima convicción.

### Pipeline ZachXBT â†’ Bomb

```
PASO 1 â€” Monitorear Twitter/X: "ZachXBT [TOKEN]"
  Si publica investigaciÃ³n â†’ clasificar en Nivel 1/2/3

PASO 2 â€” Si Nivel 2 o 3:
  â†’ Agregar a watchlist Bomb (docs/colaboracion/watchlist/bomb-candidatos.md)
  â†’ Ejecutar las 4 Capas de investigacion-tokens/README.md

PASO 3 â€” Esperar el pump post-acusaciÃ³n
  â†’ Los insiders siempre intentan un pump mÃ¡s para distribuir el resto
  â†’ Ese pump es la entrada ideal: ATH sobreextendido + narrativa ya muerta

PASO 4 â€” Confirmar ATH con checklist de 6 seÃ±ales (ver secciÃ³n "Entrada")
  â†’ Entrar Bomb desde el primer rebote post-rechazo

PASO 5 â€” Hold pasivo hasta TP
```

**Por quÃ© el pump post-acusaciÃ³n es la mejor entrada:**
Con ZachXBT encima, ningÃºn institucional nuevo compra. El pump es solo insiders
distribuyendo el Ãºltimo tramo. Cuando termina, no hay soporte â€” el colapso es libre.

**CuÃ¡ndo NO entrar aunque ZachXBT haya acusado:**
- El equipo refutÃ³ con datos on-chain verificables â†’ Nivel 1, esperar mÃ¡s evidencia
- El token aÃºn tiene un listing grande pendiente (<48h) â†’ liquidez nueva puede sostenerlo
- El funding sigue subiendo post-acusaciÃ³n â†’ el pump aÃºn no terminÃ³

---

## SelecciÃ³n de candidatos

El candidato ideal para Bomb:

```
âœ… ZachXBT Nivel 2 o 3 (seÃ±al mÃ¡s poderosa disponible)
âœ… Pump >200% en <72h sin catalizador real sostenible
âœ… Supply concentrado (top wallets >60%)
âœ… Funding >0.05% sostenido durante el pump
âœ… Insider wallet detectado (seÃ±al de distribuciÃ³n coordinada)
âœ… Vesting pendiente (presiÃ³n vendedora futura garantizada)
âœ… Catalizador ya consumido (el evento que causÃ³ el pump ya ocurriÃ³)

âŒ Listing en exchange grande <48h â€” esperar
âŒ Call channels activos â€” esperar que salgan
âŒ Funding aÃºn subiendo â€” el pump puede continuar
âŒ Mid cap >$500M con producto real â€” necesita catalizador real para colapsar
âŒ Equipo respondiÃ³ acusaciones con datos verificables â€” tesis debilitada
```

---

## Ejemplo completo â€” LAB (caso real, en curso)

```
Token:     LABUSDT
Pump:      $0.80 â†’ $4.95 (+519%) en ~5 dÃ­as
Catalizador: mobile app lanzada (3 mayo 2026) â€” consumido
Insider:   wallet realizÃ³ $1.1M durante el pump â€” detectado
Vesting:   92.35% del supply aÃºn bloqueado â€” presiÃ³n bajista estructural
Funding:   0.065% â†’ 0.038% â†’ 0.018% â†’ 0.005% (salida de longs confirmada)
Vol 4h:    -99% del pico â€” agotamiento total

Entrada ideal Bomb:
  ATH confirmado: $4.95 (pico 6 mayo, rechazo inmediato -12%)
  Entrada:        $4.60 (primer rebote post-rechazo)
  Leverage:       5x | Margen: $200 | Notional: $1,000
  Liq estimada:   $4.60 Ã— 1.20 = $5.52
  âœ… $5.52 > $4.95 Ã— 1.10 = $5.44 â€” margen sobre el ATH confirmado

TP objetivo:    $0.20 (-95.6%)
PnL esperado:   $1,000 Ã— 95.6% = $956  (+478% sobre margen)

Segunda bomba (si hubiera hecho nuevo ATH >$4.95):
  Entrada 2:  nuevo ATH confirmado + 5%
  Margen 2:   $200 adicionales
  PnL total estimado (ambas a $0.20): ~$1,920
```

---

## Alertas de seguimiento pasivo

Una vez entrada la bomba, poner 2 alertas en Binance app:

```
ALERTA â†‘ NUEVO ATH  = ATH_conocido Ã— 1.05
  â†’ Si suena: evaluar segunda bomba desde el nuevo ATH

ALERTA â†“ COLAPSO    = entry Ã— 0.50
  â†’ Si suena: verificar que el TP sigue vÃ¡lido, no hacer nada mÃ¡s
```

---

## Casos de referencia

| Token | ATH | Entry ideal | TP | Colapso esperado |
|---|---|---|---|---|
| LABUSDT | $4.95 | $4.60 | $0.20 | -95.6% |
| RAVEUSDT | $27.94 | $26.00 | $1.40 | -94.6% |
| SIRENUSDT | $3.83 | $3.60 | $0.20 | -94.4% |

---

## Diferencia con Mantis y Alpes

| | Mantis | Alpes | **Bomb** |
|---|---|---|---|
| Objetivo | Agotamiento tÃ©cnico | Techo + SL | **Techo sin SL** |
| Timeframe | Horas/dÃ­as | Semanas | **Meses** |
| SL | Estructural | ATH Ã— 1.025 | **Sin SL** |
| Leverage | 7x | 3x | **5x** |
| Capital | Por score | $100 fijo | **$150-300 (aceptable perder)** |
| GestiÃ³n | Activa | Pasiva con SL | **100% pasiva** |
| Segunda entrada | No | No | **SÃ­, si hay nuevo ATH** |
| Worst case | SL tocado | SL tocado | **LiquidaciÃ³n = -$200** |

---

## Ãšltima actualizaciÃ³n: 2026-05-08

