// ── Activation State ──────────────────────────────────────────────────────────
// Gestiona el ciclo de vida de una activación EMA por símbolo.
//
// Flujo:
//   1. EMA scanner detecta downtrend confirmado → activate()
//   2. Activación vive 60min o hasta invalidación
//   3. Cada tick, el scanner verifica si sigue activo → isActive()
//   4. Si el precio cruza el EMA en dirección contraria → invalidate()
//   5. bb_pct ≥ 0.75 mientras activo → emitir señal
// ─────────────────────────────────────────────────────────────────────────────

export interface ActivationEntry {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  activatedAt: number; // epoch ms
  expiresAt: number; // activatedAt + 60min
  ema20AtActivation: number;
  rsiAtActivation: number;
  ci14AtActivation: number;
  candlesInTrend: number;
}

export type InvalidationReason =
  | 'expired'
  | 'trend_broken' // precio cruzó el EMA en dirección contraria
  | 'ci_changed' // CI subió a lateral (>61.8) — tendencia perdida
  | 'manual';

const ACTIVATION_TTL_MS = 60 * 60 * 1000; // 60 minutos

export class ActivationState {
  private activations = new Map<string, ActivationEntry>();
  private _dirty = false;

  /** True si hubo cambios desde el último consumeDirty(). */
  isDirty(): boolean {
    return this._dirty;
  }

  /** Resetea el flag después de persistir. */
  consumeDirty(): void {
    this._dirty = false;
  }

  /**
   * Activa el scanner para un símbolo. Si ya había activación previa
   * en la misma dirección, la renueva (extiende TTL).
   * Si la dirección cambia, reemplaza la activación.
   */
  activate(
    entry: Omit<ActivationEntry, 'activatedAt' | 'expiresAt'>,
  ): ActivationEntry {
    const now = Date.now();
    const full: ActivationEntry = {
      ...entry,
      activatedAt: now,
      expiresAt: now + ACTIVATION_TTL_MS,
    };
    this.activations.set(entry.symbol, full);
    this._dirty = true;
    return full;
  }

  /**
   * Devuelve la activación activa si existe y no ha expirado.
   * Limpia automáticamente las expiradas.
   */
  getActive(symbol: string): ActivationEntry | null {
    const entry = this.activations.get(symbol);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.activations.delete(symbol);
      this._dirty = true;
      return null;
    }
    return entry;
  }

  /**
   * Invalida la activación de un símbolo con un motivo.
   * Devuelve true si había activación activa.
   */
  invalidate(symbol: string, _reason: InvalidationReason): boolean {
    if (!this.activations.has(symbol)) return false;
    this.activations.delete(symbol);
    this._dirty = true;
    return true;
  }

  isActive(symbol: string): boolean {
    return this.getActive(symbol) !== null;
  }

  /** Minutos restantes de la activación. -1 si no está activo. */
  minutesRemaining(symbol: string): number {
    const entry = this.getActive(symbol);
    if (!entry) return -1;
    return Math.max(0, Math.round((entry.expiresAt - Date.now()) / 60_000));
  }

  all(): ActivationEntry[] {
    return Array.from(this.activations.values());
  }
}
