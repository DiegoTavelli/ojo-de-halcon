// ── Activation Store ──────────────────────────────────────────────────────────
// Persiste las activaciones activas a disco para sobrevivir reinicios de PM2.
// El archivo se escribe en cada cambio de estado (activate / invalidate).
// ─────────────────────────────────────────────────────────────────────────────

import * as fs from 'fs';
import * as path from 'path';
import type { ActivationEntry } from './activation-state';

const STATE_FILE = path.resolve(
  __dirname,
  '../../../data/ema-scanner-state.json',
);

interface PersistedState {
  updatedAt: string;
  activations: ActivationEntry[];
}

export class ActivationStore {
  /** Lee activaciones del disco. Filtra las expiradas al cargar. */
  load(): ActivationEntry[] {
    try {
      if (!fs.existsSync(STATE_FILE)) return [];
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed: PersistedState = JSON.parse(raw);
      const now = Date.now();
      return (parsed.activations ?? []).filter((a) => a.expiresAt > now);
    } catch {
      return [];
    }
  }

  /** Escribe las activaciones actuales a disco. */
  save(activations: ActivationEntry[]): void {
    try {
      const dir = path.dirname(STATE_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const state: PersistedState = {
        updatedAt: new Date().toISOString(),
        activations,
      };
      fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
    } catch (err) {
      // No lanzar — el scanner sigue funcionando aunque el disco falle
      console.error('[ActivationStore] Error al guardar estado:', err);
    }
  }
}
