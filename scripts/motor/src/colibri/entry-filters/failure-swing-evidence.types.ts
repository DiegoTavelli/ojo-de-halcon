// ── failure-swing-evidence.types.ts ───────────────────────────────────────────
//
// Bundle de evidencia acumulada del failure swing — viaja desde peak1 hasta M2/M3.
//
// FILOSOFÍA: cada mecanismo (M1, M2, M3) es un camino de confirmación para
// la misma tesis. La evidencia del peak1 no se descarta cuando M1 no entra —
// se acumula y ajusta los umbrales de los mecanismos siguientes.
//
// "Subjects adjusted their termination bound on the second decision in proportion
//  to their confidence in the first." — Sequential Mechanisms for Evidence Acquisition
//
// Referencia: docs/arquitectura/colibri/entry-mechanisms/README.md
// ──────────────────────────────────────────────────────────────────────────────

// ─── 1. Snapshot del evento original (peak1) ─────────────────────────────────

/**
 * Todo lo relevante del momento en que se formó peak1.
 * Capturado UNA VEZ cuando el engine detecta el pico — no cambia después.
 * Viaja a M2 y M3 como evidencia acumulada de la distribución original.
 */
export interface Peak1Snapshot {
  /** RSI en peak1 (extremum1) */
  rsi: number;

  /** Calidad del evento peak1 — score consolidado del peak1-quality.evaluator */
  qualityScore: number; // 0–3 típico: <0 = forzó requirePeak2, 0 = débil, 2–3 = fuerte

  /** Razón por la que requirePeak2 fue activado, si aplica */
  requirePeak2Reason: string | null;

  /** Vol de la vela peak1 relativo al baseline de 20 velas */
  volRatio: number;

  /** OB ratio (bid/ask) en el momento exacto del peak1 */
  obRatio: number;

  /**
   * CLV de la vela de peak1: (close-low)/(high-low)×2-1 → [-1,+1]
   * >0.5 SHORT = compradores absorbieron → SC, requirePeak2
   * <-0.5 SHORT = sellers dominaron → distribución confirmada
   */
  clv: number;

  /** Precio high de la vela peak1 — para UTAD check en peak2 */
  priceHigh: number;

  /** Contexto HTF en el momento del peak1 */
  htf4hBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';

  /** RSI 1h al momento del peak1 — confirma o contradice el TF mayor */
  rsi1h: number;
}

// ─── 2. Snapshot del pivot (pullback entre peak1 y peak2) ────────────────────

/**
 * El pivot es el mínimo del RSI entre peak1 y peak2.
 * Su profundidad y posición relativa al nivel 50 determinan si la corrección
 * fue real (entró en territorio bajista) o solo ruido en zona alcista.
 */
export interface PivotSnapshot {
  /** RSI en el punto más bajo entre peak1 y peak2 */
  rsi: number;

  /** peak1.rsi - pivot.rsi — profundidad del pullback en puntos */
  depth: number;

  /**
   * El RSI cruzó por debajo de 50 durante el pullback.
   * Wilder: por debajo de 50 = RSI en rango de bear market (10-60).
   * Si true: la corrección fue estructuralmente significativa, no solo ruido en zona alta.
   */
  crossedBelow50: boolean;
}

// ─── 3. Snapshot del estado en peak2 (al momento de evaluar) ─────────────────

/**
 * Contexto capturado cuando se detecta peak2 (lower high del RSI).
 * Contiene tanto los datos propios de peak2 como los DELTAS vs peak1 —
 * el delta es más informativo que cualquier valor absoluto.
 *
 * Ejemplo trader: OB bajó de 3.12 a 0.7 entre peaks → compradores se fueron.
 * Eso vale más que saber que "OB ahora es 0.7".
 */
export interface Peak2Snapshot {
  /** RSI en peak2 (extremum2) */
  rsi: number;

  /** Vol de la vela peak2 relativo al baseline de 20 velas */
  volRatio: number;

  /** OB ratio en peak2 — comparar con peak1.obRatio para el delta */
  obRatio: number;

  /** CLV de la vela peak2 */
  clv: number;

  /** Precio high de la vela peak2 — para UTAD check */
  priceHigh: number;

  // ── Deltas entre peak1 y peak2 — el corazón de la evidencia ─────────────

  /**
   * peak1.rsi - peak2.rsi — cuánto más bajo quedó el segundo pico.
   * >5pts = lower high claro, convicción bajista.
   * 1-3pts = lower high marginal, puede ser ruido.
   */
  rsiMarginBelowPeak1: number;

  /**
   * peak1.obRatio - peak2.obRatio — cambio en presión de libro entre picos.
   * Positivo = OB se hizo más bajista (compradores salieron).
   * Negativo = OB se hizo más alcista (compradores entraron en el retest → señal débil).
   *
   * El caso más fuerte para SHORT: peak1.ob=3.12 → peak2.ob=0.7 → delta=+2.42
   * "Los compradores que sostenían el libro en peak1 se fueron para peak2"
   */
  obDelta: number;

  /**
   * peak1.volRatio - peak2.volRatio — divergencia de volumen entre picos.
   * Positivo = vol en peak2 < vol en peak1 → no demand clásico de Wyckoff.
   * Negativo = vol creció en el retest → posible absorción, señal débil.
   */
  volDivergence: number;
}

// ─── 4. Bundle completo — viaja por todo el pipeline ─────────────────────────

/**
 * Evidencia acumulada del failure swing desde el primer pico hasta la evaluación.
 * Se construye progresivamente: peak1 → pivot → peak2.
 * M2 (FormingCandleWorker) y M3 (LPSY) reciben este bundle como contexto.
 *
 * Uso en M2: ajusta minConfirmations del worker según qualityScore de peak1.
 * Uso en M3: ajusta minAxes de LPSY según qualityScore de peak1 y obDelta.
 */
export interface FailureSwingEvidenceBundle {
  direction: 'SHORT' | 'LONG';
  peak1: Peak1Snapshot;
  pivot: PivotSnapshot;
  peak2: Peak2Snapshot | null; // null si aún no se detectó peak2 (en M3 path)
}

// ─── 5. Score de confianza derivado — para logs y decisiones ─────────────────

/**
 * Score de confianza acumulado (0–10) calculado a partir del bundle completo.
 * No reemplaza los gates binarios — los complementa con una lectura holística.
 *
 * Uso primario: logs ("confianza=7/10") y ajuste dinámico de umbrales en M2/M3.
 * NO es el gatillo de entrada — los mecanismos siguen siendo los gatillos.
 */
export interface FailureSwingConfidence {
  /** Score total 0–10 */
  score: number;

  /** Desglose por componente — para logs y diagnóstico */
  breakdown: {
    /** peak1Quality.score normalizado — +0 a +3 */
    peak1Quality: number;

    /**
     * Profundidad y posición del pivot — +0 a +2
     *   +1 si depth ≥ 7pts  (pullback real)
     *   +1 si crossedBelow50 (entró en rango bajista de Wilder)
     */
    pivotDepth: number;

    /**
     * Lower high margin — +0 a +2
     *   +1 si rsiMarginBelowPeak1 ≥ 3pts
     *   +1 si rsiMarginBelowPeak1 ≥ 6pts
     */
    lowerHighMargin: number;

    /**
     * Delta OB entre peaks — +0 a +2
     *   +1 si obDelta > 0.5 (OB se hizo más bajista)
     *   +1 si obDelta > 1.5 (cambio drástico — compradores salieron)
     */
    obFlip: number;

    /**
     * Divergencia de volumen — +0 a +1
     *   +1 si volDivergence > 0.3 (vol cayó en el retest = no demand)
     */
    volumeDivergence: number;
  };

  /** Umbrales sugeridos basados en el score (para M2 y M3) */
  thresholds: {
    /**
     * Mínimo de snapshots que debe confirmar el FormingCandleWorker en M2.
     * score ≥ 7 → 1/4  (alta confianza previa, worker confirma rápido)
     * score 4–6 → 2/4  (confianza media, estándar actual)
     * score < 4 → 3/4  (baja confianza, pedir más confirmación)
     */
    workerMinConfirmations: 1 | 2 | 3;

    /**
     * Mínimo de ejes VSA para LPSY en M3.
     * score ≥ 7 → 2/3  (peak fuerte reduce exigencia VSA)
     * score < 7 → 3/3  (compensar con VSA completo)
     */
    lpsyMinAxes: 2 | 3;
  };
}
