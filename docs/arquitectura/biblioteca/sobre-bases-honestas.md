# Sobre Bases Honestas — El Problema de Construir desde Mediciones Mentirosas

> *Escrito en julio 2026, después de descubrir que el "68% WR" que
> guiaba el desarrollo de S2 tenía un sesgo de lookforward en la
> capa S1. Lo que sigue no es una autopsia — es una brújula.*

---

## El problema que nos repite

No es la primera vez. Tampoco será la última si no lo nombramos con precisión.

El patrón es siempre igual:

1. Corremos un backtest con una hipótesis genuina
2. El número es bueno — muy bueno
3. Nos emocionamos. La emoción es legítima, el entusiasmo es productivo
4. Empezamos a modelar *encima* de ese número como si fuera tierra firme
5. Varias sesiones después descubrimos que el número tenía un sesgo silencioso
6. Todo lo construido encima tambalea

El error no está en el paso 3. La emoción ante un hallazgo es la gasolina del trabajo científico.
El error está en el paso 4: construir encima sin verificar la base.

---

## Feynman en Caltech, 1974 — el discurso que deberíamos leer antes de cada backtest

En su commencement address en Caltech, Feynman habló de la "Cargo Cult Science":
las islas del Pacífico donde los nativos construían pistas de aterrizaje falsas,
encendían antorchas en los costados, se sentaban en torres de bambú con auriculares de madera.
La forma era perfecta. El ritual era correcto. Los aviones no llegaban.

> *"They're doing everything right. The form is perfect. It looks exactly
> the way it looked before. But it doesn't work."*

Feynman llamaba "Cargo Cult Science" a la investigación que tiene todas las apariencias
de la ciencia — hipótesis, datos, estadísticas, conclusiones — pero le falta una cosa:
la integridad científica de verificar que estás midiendo lo que creés que estás midiendo.

Nuestro h122 tenía la forma perfecta: scanner, contexto 4h, votos MACD, votos EMA, gate OOS.
Pero la vela 4h que alimentaba los votos era la que estaba en formación, no la cerrada.
La pista de aterrizaje era de bambú.

El hallazgo más importante de Feynman en ese discurso no es el diagnóstico. Es la cura:

> *"The first principle is that you must not fool yourself —
> and you are the easiest person to fool."*
>
> *"After you've not fooled yourself, it's easy not to fool other scientists
> by just being honest in a conventional way."*
>
> — Richard Feynman, *Cargo Cult Science*, Caltech 1974

**Aplicado a nuestro sistema:** el protocolo INTEGRIDAD-DATOS.md existe exactamente
para esto. Antes de cada test, nombrar explícitamente qué vela se está usando
y de qué timestamp. Si no se puede nombrarlo con precisión, no se corre el test.

---

## Kuhn y la anomalía que salva

Thomas Kuhn describió el progreso científico no como una acumulación lineal de conocimiento
sino como una serie de *anomalías* que colapsan paradigmas y los reconstruyen desde otro lugar.

El ciclo de Kuhn:

```
Paradigma normal → anomalía aparece → crisis → revolución → nuevo paradigma
```

Lo crucial: **la anomalía no es el fracaso del paradigma anterior. Es la prueba de que
el sistema es lo suficientemente maduro como para detectar sus propias mentiras.**

Un sistema que no puede encontrar sus propios sesgos es un sistema que no tiene los
instrumentos para hacerlo. Nosotros encontramos el sesgo. Eso no es fracaso —
es evidencia de que el protocolo funciona.

> *"A shift in the paradigm doesn't add to the edifice of knowledge —
> it rebuilds it from a different foundation."*
> — Thomas Kuhn, *The Structure of Scientific Revolutions*, 1962

La pregunta después de cada colapso de paradigma no es "¿para qué tanto trabajo?"
Es: "¿qué queda en pie? ¿Qué de lo que construimos era estructura real y qué era decorado?"

En nuestro caso:
- **Queda en pie:** `gates.ts` con `evaluateM1A` y `evaluateCIMA` — validados en producción real
- **Queda en pie:** `signal-scanner.ts` y `sim-1m.ts` — sin lookforward, auditados en INTEGRIDAD-DATOS.md
- **Queda en pie:** el concepto de `macdVote + emaVote` — las funciones son correctas, solo se alimentaban de la vela equivocada
- **Queda en pie:** los patrones de h140 (barsInS1=1, ct≤1) — la *dirección* del hallazgo puede ser real aunque el WR estuviera inflado
- **Se derrumba:** el número 68% como línea de base del modelo

Reconstruir desde una base honesta no borra el trabajo anterior.
Lo pone en el lugar correcto.

---

## Pólya y el paso que siempre salteamos

George Pólya, matemático húngaro, publicó en 1945 *How to Solve It* —
una guía de heurísticas para resolver cualquier problema.
Su primer paso, el más importante, es también el más frecuentemente ignorado:

> **Entender el problema.**
>
> "Understand the problem" is often neglected as being obvious and is not
> even mentioned in many classes. Yet people are often stymied simply
> because they don't understand it fully, or even in part.

El problema que Pólya pide entender tiene cuatro preguntas:

1. ¿Cuál es la incógnita? *(¿qué queremos medir realmente?)*
2. ¿Cuáles son los datos disponibles? *(¿de dónde vienen los números?)*
3. ¿Cuál es la condición? *(¿qué tiene que ser verdad para que la medición sea válida?)*
4. ¿Es posible satisfacer la condición? *(¿tenemos los datos para hacer esta prueba sin sesgo?)*

Aplicado a h122:

| Pregunta Pólya | Respuesta honesta |
|---|---|
| ¿Qué queremos medir? | ¿El contexto 4h cerrado predice mejor los trades FS? |
| ¿De dónde vienen los datos? | `map4h.get(alignTo4h(sig.ts))` — vela en formación, no cerrada |
| ¿Qué tiene que ser verdad? | Que el contexto 4h sea conocido ANTES del trade |
| ¿Es posible sin sesgo? | Sí — usando `sig.ctx4h` que ya usa `lookup4h` correcto |

Si hubiéramos pasado por estas cuatro preguntas antes de correr h122,
el sesgo aparecía en la columna 2, antes de producir un solo número.

**El protocolo pre-prueba de INTEGRIDAD-DATOS.md es Pólya formalizado.**
No es burocracia. Es el paso que siempre salteamos.

---

## Lo que encontramos — y vale

Es fácil ver solo el problema. Difícil es ver lo que el problema reveló.

### 1. El framework productivo no miente

`signal-scanner.ts`, `gates.ts`, `sim-1m.ts` — auditados, sin lookforward.
Estos son los cimientos reales del edificio. El motor en producción está ejecutando
desde una base limpia.

### 2. El concepto S1 es estructuralmente sólido

`macdVote + emaVote` con `sig.ctx4h` (vela cerrada) es una idea legítima.
La arquitectura es correcta. Solo la implementación en el test la alimentaba
de la vela equivocada. Corregir eso no requiere repensar el modelo —
requiere un test honesto que use la fuente correcta.

### 3. Las funciones de gate ya están en el framework

`evaluateM1A(sig)` y `evaluateCIMA(sig)` están en `framework/engine/gates.ts`.
Son el Sistema 1 completo: anchorFired, rsi1hNorm, obDistPct, cimaSlopeOk, Lupa score.
No hay que reinventarlos en cada test. Están ahí. Solo hay que importarlos.

### 4. Los patrones de h140 (lenguaje 1h) tienen dirección real

`barsInS1=1` → SHORT más limpio. `ct≤1` → transición sin contradicción.
El WR inflado era el número — no la dirección del patrón.
La dirección puede sobrevivir a la corrección del sesgo. Hay que medirla desde una base honesta.

### 5. Sabemos exactamente dónde está la frontera

El sesgo no era oculto ni complejo. Era una línea de código reproducible.
Eso significa que el fix es igualmente concreto.
No estamos perdidos en un espacio de hipótesis — sabemos exactamente qué medir
y con qué datos para obtener el número real.

---

## La esperanza estructural: el camino limpio desde aquí

El siguiente test que corremos tiene una arquitectura posible sin inventar nada:

```
evaluateM1A(sig).gate || evaluateCIMA(sig).gate    ← Sistema 1, del framework
+
macdVote(sig.ctx4h) + emaVote(sig.ctx4h) ≥ 2      ← Sistema 2, con vela cerrada
```

Eso es el baseline honesto. Cuando tengamos ese número —
sea 58%, sea 63%, sea 68% — será real.
Y desde ahí, cualquier variable de S2 que agregue +3pp en OOS
será un hallazgo genuino, no un artefacto.

El camino de tortuga que describió el trader es el correcto:
un paso sólido vale más que diez pasos sobre arena.

---

## Una cita que no habíamos incorporado — del propio Feynman

Hay una segunda parte del discurso de Cargo Cult que pocas veces se cita:

> *"If you're doing an experiment, you should report everything that you think
> might make it invalid — not only what you think is right about it.
> Details that could throw doubt on your interpretation must be given,
> if you know them."*

Esto es lo que hace INTEGRIDAD-DATOS.md. No es un documento de fracasos.
Es el documento que, cada vez que encontramos un sesgo, lo escribe para que
no pueda ser ignorado en el próximo experimento.

La honestidad sobre lo que podría invalidar una medición
es lo que distingue al científico del vendedor de ilusiones.
Nosotros elegimos ser lo primero.

---

## La regla que queda

> **Nunca modelar encima de un número que no ha pasado por INTEGRIDAD-DATOS.md.**

No importa cuán bueno sea el número. No importa la emoción del momento.
La base antes que el edificio. Siempre.

---

*Escrito: 2026-07-04*
*Ocasión: descubrimiento del sesgo lookforward en h122 y export-for-ui-s1*
*Fuentes: Feynman (Cargo Cult Science, 1974), Kuhn (Structure of Scientific Revolutions, 1962), Pólya (How to Solve It, 1945)*
*Leer cuando: el WR del próximo backtest sea demasiado bueno para ser verdad*
