/**
 * capital-pool.service.ts
 *
 * Gestión del pool de capital del Smart Grid.
 * $1000 USDC compartido entre todos los símbolos activos.
 *
 * Reglas:
 *   - Cada símbolo tiene un capital asignado (de SG_SYMBOL_PARAMS).
 *   - Al abrir un grid: allocate(symbol, amount) → resta de available.
 *   - Al cerrar un grid: release(symbol) → devuelve al available.
 *   - Si available < amount → no se puede abrir (retorna false).
 *   - Se persiste en data/smart-grid/pool.json.
 */

import { Injectable, Logger } from '@nestjs/common';
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { SG_POOL_CONFIG } from '../smart-grid.config';
import type { SgPoolState } from '../smart-grid.types';

const POOL_PATH = resolve(__dirname, '../../../../motor/data/smart-grid/pool.json');

@Injectable()
export class CapitalPoolService {
  private readonly logger = new Logger(CapitalPoolService.name);
  private state: SgPoolState;

  constructor() {
    this.state = this.load();
  }

  // ─── Consultas ──────────────────────────────────────────────────────────────

  getAvailable(): number {
    return this.state.availableUSD;
  }

  getTotal(): number {
    return this.state.totalUSD;
  }

  getAllocated(): Record<string, number> {
    return { ...this.state.allocated };
  }

  getAllocatedForSymbol(symbol: string): number {
    return this.state.allocated[symbol] ?? 0;
  }

  getSnapshot(): SgPoolState {
    return { ...this.state, allocated: { ...this.state.allocated } };
  }

  // ─── Allocate / Release ──────────────────────────────────────────────────────

  /**
   * Intenta reservar `amount` USD del pool para `symbol`.
   * Retorna true si se pudo, false si no hay capital suficiente.
   */
  allocate(symbol: string, amount: number): boolean {
    if (this.state.allocated[symbol]) {
      this.logger.warn(
        `${symbol}: ya tiene capital asignado ($${this.state.allocated[symbol]})`,
      );
      return false;
    }

    const deployedPct =
      (this.state.totalUSD - this.state.availableUSD) / this.state.totalUSD;
    if (deployedPct >= SG_POOL_CONFIG.maxDeployedPct) {
      this.logger.warn(
        `Pool al ${(deployedPct * 100).toFixed(0)}% — no se asigna capital a ${symbol}`,
      );
      return false;
    }

    if (this.state.availableUSD - amount < SG_POOL_CONFIG.minReserveUSD) {
      this.logger.warn(
        `${symbol}: asignar $${amount} dejaría solo $${(this.state.availableUSD - amount).toFixed(0)} — bajo la reserva mínima`,
      );
      return false;
    }

    this.state.availableUSD -= amount;
    this.state.allocated[symbol] = amount;
    this.state.updatedAt = Date.now();
    this.persist();

    this.logger.log(
      `Pool: asignado $${amount} a ${symbol} | disponible: $${this.state.availableUSD.toFixed(0)}`,
    );
    return true;
  }

  /**
   * Libera el capital de `symbol` de vuelta al pool.
   */
  release(symbol: string): void {
    const amount = this.state.allocated[symbol];
    if (!amount) {
      this.logger.warn(`${symbol}: no tiene capital asignado para liberar`);
      return;
    }

    this.state.availableUSD += amount;
    delete this.state.allocated[symbol];
    this.state.updatedAt = Date.now();
    this.persist();

    this.logger.log(
      `Pool: liberado $${amount} de ${symbol} | disponible: $${this.state.availableUSD.toFixed(0)}`,
    );
  }

  // ─── Persistencia ────────────────────────────────────────────────────────────

  private load(): SgPoolState {
    try {
      const raw = readFileSync(POOL_PATH, 'utf-8');
      return JSON.parse(raw) as SgPoolState;
    } catch {
      this.logger.warn('pool.json no encontrado — iniciando con pool limpio');
      const fresh: SgPoolState = {
        totalUSD: SG_POOL_CONFIG.totalUSD,
        availableUSD: SG_POOL_CONFIG.totalUSD,
        allocated: {},
        updatedAt: Date.now(),
      };
      this.persist(fresh);
      return fresh;
    }
  }

  private persist(state?: SgPoolState): void {
    writeFileSync(POOL_PATH, JSON.stringify(state ?? this.state, null, 2));
  }
}
