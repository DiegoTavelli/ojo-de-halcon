/**
 * grid-state.service.ts
 *
 * Persistencia del estado de todos los grids activos.
 * Lee/escribe data/smart-grid/grids.json.
 * También escribe el historial de episodios cerrados en history/YYYY-MM-DD.jsonl.
 *
 * Es el único punto de verdad sobre qué está corriendo y en qué estado.
 * Todos los demás servicios leen/escriben a través de este.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  readFileSync,
  writeFileSync,
  appendFileSync,
  existsSync,
  readdirSync,
} from 'fs';
import { resolve } from 'path';
import type {
  SgSymbolState,
  SgEpisodeRecord,
  SgGridEvent,
} from '../smart-grid.types';

const GRIDS_PATH = resolve(
  __dirname,
  '../../../../motor/data/smart-grid/grids.json',
);
const HISTORY_DIR = resolve(
  __dirname,
  '../../../../motor/data/smart-grid/history',
);
const GRID_EVENTS_DIR = resolve(__dirname, '../../../../motor/data/smart-grid');

@Injectable()
export class GridStateService {
  private readonly logger = new Logger(GridStateService.name);
  private states: Record<string, SgSymbolState> = {};

  constructor() {
    this.states = this.load();
  }

  // ─── Lectura ─────────────────────────────────────────────────────────────────

  getAll(): Record<string, SgSymbolState> {
    return Object.fromEntries(
      Object.entries(this.states).map(([k, v]) => [k, { ...v }]),
    );
  }

  get(symbol: string): SgSymbolState | null {
    return this.states[symbol] ?? null;
  }

  getOrCreate(symbol: string): SgSymbolState {
    if (!this.states[symbol]) {
      this.states[symbol] = this.blank(symbol);
    }
    return this.states[symbol];
  }

  // ─── Escritura ───────────────────────────────────────────────────────────────

  set(symbol: string, partial: Partial<SgSymbolState>): void {
    const current = this.getOrCreate(symbol);
    this.states[symbol] = {
      ...current,
      ...partial,
      symbol,
      updatedAt: Date.now(),
    };
    this.persist();
  }

  /** Limpia el estado de un símbolo — vuelve a IDLE */
  reset(symbol: string): void {
    this.states[symbol] = this.blank(symbol);
    this.persist();
  }

  // ─── Historial de episodios ───────────────────────────────────────────────────

  getRecentEpisodes(days = 30): SgEpisodeRecord[] {
    const records: SgEpisodeRecord[] = [];
    try {
      if (!existsSync(HISTORY_DIR)) return [];
      const files = readdirSync(HISTORY_DIR)
        .filter((f) => f.endsWith('.jsonl'))
        .sort()
        .slice(-days);
      for (const file of files) {
        const lines = readFileSync(resolve(HISTORY_DIR, file), 'utf-8')
          .split('\n')
          .filter(Boolean);
        for (const line of lines) {
          try {
            records.push(JSON.parse(line) as SgEpisodeRecord);
          } catch {
            /* skip malformed */
          }
        }
      }
    } catch (e) {
      this.logger.error(`Error leyendo historial: ${(e as Error).message}`);
    }
    return records.sort((a, b) => b.closedAt - a.closedAt);
  }

  getGridEvents(date: string): SgGridEvent[] {
    const filePath = resolve(GRID_EVENTS_DIR, `grids-${date}.jsonl`);
    if (!existsSync(filePath)) return [];
    try {
      return readFileSync(filePath, 'utf-8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as SgGridEvent);
    } catch (e) {
      this.logger.error(`Error leyendo grid events: ${(e as Error).message}`);
      return [];
    }
  }

  appendGridEvent(ev: SgGridEvent): void {
    const date = new Date(ev.ts).toISOString().slice(0, 10);
    const path = resolve(GRID_EVENTS_DIR, `grids-${date}.jsonl`);
    try {
      appendFileSync(path, JSON.stringify(ev) + '\n');
    } catch (e) {
      this.logger.error(
        `No se pudo escribir grid event: ${(e as Error).message}`,
      );
    }
  }

  appendEpisode(record: SgEpisodeRecord): void {
    const date = new Date(record.closedAt).toISOString().slice(0, 10);
    const path = resolve(HISTORY_DIR, `${date}.jsonl`);
    try {
      appendFileSync(path, JSON.stringify(record) + '\n');
    } catch (e) {
      this.logger.error(
        `No se pudo escribir historial: ${(e as Error).message}`,
      );
    }
  }

  // ─── Persistencia ────────────────────────────────────────────────────────────

  private load(): Record<string, SgSymbolState> {
    try {
      if (!existsSync(GRIDS_PATH)) return {};
      const raw = readFileSync(GRIDS_PATH, 'utf-8').trim();
      if (!raw || raw === '{}') return {};
      return JSON.parse(raw) as Record<string, SgSymbolState>;
    } catch (e) {
      this.logger.error(`Error cargando grids.json: ${(e as Error).message}`);
      return {};
    }
  }

  private persist(): void {
    try {
      writeFileSync(GRIDS_PATH, JSON.stringify(this.states, null, 2));
    } catch (e) {
      this.logger.error(`Error guardando grids.json: ${(e as Error).message}`);
    }
  }

  private blank(symbol: string): SgSymbolState {
    return {
      symbol,
      state: 'IDLE',
      config: null,
      levels: [],
      openedAt: null,
      waitingSince: null,
      reanchors: 0,
      pnlAccumUSD: 0,
      roundTrips: 0,
      lastRegime: null,
      updatedAt: Date.now(),
      stopOrderId: null,
      liqPrice: null,
      stopPrice: null,
      fillsLastTs: null,
      unpairedFills: [],
    };
  }
}
