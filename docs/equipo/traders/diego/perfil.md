# Perfil — Diego

## Identidad en el sistema
- **Rol:** trader principal, decisiones finales, operaciones con capital real
- **En el proyecto:** estrategias, análisis de mercado, Pilar 1 y Pilar 2, feedback operativo

## Zona horaria
- **Argentina — GMT-3 (UTC-3)**
- Funding resets en horario local:
  - 16:00 UTC → **13:00 Argentina**
  - 00:00 UTC → **21:00 Argentina**
  - 08:00 UTC → **05:00 Argentina** (impráctico)

## Capital operativo
- Pilar 1: ~$3,000 distribuidos en grids activos
- Pilar 2: ~$100–$200 por operación

## Perfil de riesgo
- Conservador en Pilar 1 (grids neutrales 3x, margen isolated)
- Oportunista en Pilar 2 (capital limitado, stops definidos siempre)
- Delega análisis a Claude, toma decisiones finales él

## Sesgos identificados — en proceso de corrección

### Sesgo de holdeo por expectativa máxima
**Qué pasa:** en posiciones ganadoras o con tesis correcta, tiende a no cerrar esperando el resultado óptimo teórico ("que el token muera", "liquidación en $1.23"). Mientras tanto el mercado ofrece y retira ventanas de ganancia real.

**Ejemplo concreto (abr 2026, GUAUSDT):** la tesis era correcta (pump sin fundamento, float bajo, funding positivo). Hubo una ventana de ~$70 de ganancia. No se cerró esperando más. Después el precio recuperó y la posición quedó en pérdida temporal.

**La trampa mental:** la distancia a la liquidación funciona como "red de seguridad psicológica" que permite no tomar la decisión de salida. El razonamiento implícito es "no me liquidan, entonces puedo esperar". Pero el costo real es el opportunity cost — esos $70 podrían haberse reinvertido en el siguiente setup.

**Corrección en proceso:**
- Definir TP antes de entrar, no después
- Cuando el mercado ofrece el TP → cerrar, no negociar con uno mismo
- Claude debe marcar activamente cuando el precio toca o acerca a la zona de TP definida
- Preferir 3 trades de $30 bien ejecutados que 1 trade de $70 mal gestionado

### Implicancia para Claude
- Al diseñar la estrategia: incluir siempre TP explícito en precio y en % ganancia esperada
- Durante el trade: avisar proactivamente cuando el precio llega al 70-80% del TP objetivo
- Si el usuario duda en cerrar en TP: recordar este sesgo, no reforzar el holdeo
- Proponer cierre parcial (50%) en TP1 como opción de compromiso cuando el usuario duda
- **Tokens de float ultra bajo (GUA, CRASH, etc): la ventana de ganancia es de minutos a pocas horas — si no hay TP definido antes de entrar, no entrar**

### Regla operativa derivada (abr 2026)
Después de perder capital en GUA y CRASH por no tomar ganancias disponibles, el usuario tomó la decisión correcta: **mover el capital de Pilar 2 impulsivo a los grids de Pilar 1**. Esa es la respuesta correcta cuando el patrón de pérdida se repite.

**Señales de que está siendo impulsivo — Claude debe frenar:**
- Quiere entrar a un token que pumpeó >30% en las últimas 6h
- No tiene TP definido antes de preguntar la entrada
- Dice "puede dar mucho" o "si espero puede llegar a X"
- Es de noche o lleva más de 1h mirando el mismo chart

**En ese momento Claude debe decir directamente:** "Antes de analizar esto, ¿cuál es tu TP y tu SL? Si no los tenés definidos, no entramos."

## Estilo de comunicación
- Respuestas directas y accionables
- Prefiere semáforos y tablas sobre texto largo
- Español rioplatense

## Documentación personal
- Watchlist y seguimiento de trades: `docs/traders/diego/watchlist.md`

---
> Nota futura: a medida que el sistema escale, registrar aquí diferencias de estilo
> respecto a Manuel si emergen (nivel de detalle técnico, tolerancia al riesgo, etc.)
