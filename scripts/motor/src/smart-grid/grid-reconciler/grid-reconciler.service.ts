/**
 * grid-reconciler.service.ts
 *
 * Reconciliación al arranque: compara grids.json contra Binance.
 *
 * Problema original (bug 2026-06-14): si el API de Binance devuelve arrays
 * vacíos silenciosamente (rate limit, blip de red), el reconciler marcaba todos
 * los grids como STOP_HIT. 14 grids destruidos en 11 segundos.
 *
 * Diseño actual — una sola pasada:
 *   1. Obtener datos de todos los activos en PARALELO (throttle 5 a la vez)
 *   2. Circuit breaker: si ≥3 símbolos muestran 0 órdenes sin error de API →
 *      imposible en mercado real → abortar, no tocar ningún estado
 *   3. Procesar cada resultado con los datos ya obtenidos (sin segundas consultas
 *      salvo la confirmación de STOP_HIT)
 *
 * Casos:
 *   A. 0 órdenes + 0 posición → STOP_HIT candidato → 1 confirmación con delay
 *   B. Órdenes en Binance sin match en estado → actualizar orderIds (desync)
 *   C. Órdenes coinciden → loguear OK, no tocar
 *
 * La reconciliación NO cancela ni coloca órdenes — solo observa y actualiza.
 */

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as https from 'https';
import * as crypto from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import { GridStateService } from '../state/grid-state.service';
import { CapitalPoolService } from '../pool/capital-pool.service';
import { SG_ACTIVE_SYMBOLS } from '../smart-grid.config';
import type { SgGridEvent } from '../smart-grid.types';

// Smart Grid usa sub-cuenta dedicada (One-way mode, siempre producción)
for (const file of ['build/.env', 'build/.env.smartgrid']) {
  const p = path.resolve(process.cwd(), file);
  if (fs.existsSync(p)) {
    const lines = fs.readFileSync(p, 'utf-8').split('\n');
    for (const line of lines) {
      const [k, ...v] = line.split('=');
      if (k && v.length) process.env[k.trim()] = v.join('=').trim();
    }
  }
}

const BASE_FAPI = 'https://fapi.binance.com';
const CIRCUIT_BREAKER_THRESHOLD = 3; // ≥3 STOP_HIT simultáneos = falla de API
const STOP_HIT_CONFIRM_DELAY_MS = 4000;
const FETCH_CONCURRENCY = 5; // requests paralelos máximos a Binance

interface BinanceOrder {
  orderId: number;
  symbol: string;
  status: string;
  side: string;
  price: string;
}

interface BinancePosition {
  symbol: string;
  positionAmt: string;
  entryPrice: string;
  unrealizedProfit: string;
}

interface SymbolSnapshot {
  symbol: string;
  openOrders: BinanceOrder[];
  positionAmt: number;
  fetchError: string | null;
}

@Injectable()
export class GridReconcilerService implements OnModuleInit {
  private readonly logger = new Logger(GridReconcilerService.name);

  constructor(
    private readonly gridState: GridStateService,
    private readonly capitalPool: CapitalPoolService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.sleep(3000);
    await this.reconcileAll();
  }

  async reconcileAll(): Promise<void> {
    this.logger.log('Iniciando reconciliación de grids con Binance...');

    const activeSymbols = SG_ACTIVE_SYMBOLS.filter((sym) => {
      const s = this.gridState.get(sym);
      return s?.state === 'NEUTRAL_ACTIVE' || s?.state === 'TRENDING_ACTIVE';
    });

    if (activeSymbols.length === 0) {
      this.logger.log('No hay grids activos — reconciliación omitida.');
      return;
    }

    // ── Pasada única: obtener datos de Binance en paralelo ────────────────────
    const snapshots = await this.fetchAllParallel(
      activeSymbols,
      FETCH_CONCURRENCY,
    );

    // ── Circuit breaker ───────────────────────────────────────────────────────
    // Un STOP_HIT real cierra 1 grid. Ver ≥3 simultáneos con fetchError=null
    // solo ocurre cuando la API devuelve arrays vacíos por rate limit o blip.
    const emptyWithoutApiError = snapshots.filter(
      (s) =>
        s.fetchError === null &&
        s.openOrders.length === 0 &&
        Math.abs(s.positionAmt) < 0.001,
    );

    if (emptyWithoutApiError.length >= CIRCUIT_BREAKER_THRESHOLD) {
      this.logger.error(
        `Reconciliación ABORTADA — circuit breaker: ${emptyWithoutApiError.length} símbolos` +
          ` muestran 0 órdenes sin error de API simultáneamente` +
          ` (${emptyWithoutApiError.map((s) => s.symbol).join(', ')}).` +
          ` Imposible en mercado real → falla de API. Ningún estado modificado.`,
      );
      return;
    }

    // ── Procesar cada símbolo con los datos ya obtenidos ─────────────────────
    for (const snapshot of snapshots) {
      try {
        await this.processSnapshot(snapshot);
      } catch (e) {
        this.logger.error(
          `${snapshot.symbol}: error procesando snapshot — ${(e as Error).message}`,
        );
      }
    }

    this.logger.log('Reconciliación completada.');
  }

  private async processSnapshot(snap: SymbolSnapshot): Promise<void> {
    const { symbol, openOrders, positionAmt, fetchError } = snap;

    if (fetchError !== null) {
      this.logger.warn(
        `${symbol}: fetch falló (${fetchError}) — omitido, estado sin cambios.`,
      );
      return;
    }

    const state = this.gridState.get(symbol);
    if (!state) return;

    const stateOrderIds = new Set(
      state.levels
        .filter((l) => l.orderId !== null)
        .map((l) => String(l.orderId)),
    );
    const binanceOrderIds = new Set(openOrders.map((o) => String(o.orderId)));
    const matchingOrders = [...stateOrderIds].filter((id) =>
      binanceOrderIds.has(id),
    );

    this.logger.log(
      `${symbol}: estado=${state.state} | binance=${openOrders.length} órdenes` +
        ` pos=${positionAmt.toFixed(4)} | match=${matchingOrders.length}/${stateOrderIds.size}`,
    );

    // ── Caso A: 0 órdenes + 0 posición → posible STOP_HIT ────────────────────
    if (openOrders.length === 0 && Math.abs(positionAmt) < 0.001) {
      await this.handlePossibleStopHit(symbol, state);
      return;
    }

    // ── Caso B: órdenes en Binance sin coincidencia con el estado ─────────────
    if (openOrders.length > 0 && matchingOrders.length === 0) {
      this.logger.warn(
        `${symbol}: ⚠️ DESINCRONIZACIÓN — Binance tiene ${openOrders.length} órdenes` +
          ` pero ninguna coincide con el estado. Actualizando orderIds.`,
      );
      const updatedLevels = state.levels.map((lv) => {
        const match = openOrders.find(
          (o) =>
            o.side === lv.side &&
            Math.abs(parseFloat(o.price) / lv.price - 1) < 0.001 &&
            o.status === 'NEW',
        );
        return match ? { ...lv, orderId: String(match.orderId) } : lv;
      });
      this.gridState.set(symbol, { levels: updatedLevels });
      this.logger.log(`${symbol}: orderIds actualizados desde Binance.`);
      return;
    }

    // ── Caso C: todo OK ───────────────────────────────────────────────────────
    if (matchingOrders.length > 0) {
      this.logger.log(
        `${symbol}: ✅ Consistente (${matchingOrders.length} órdenes activas).`,
      );
    }
  }

  // ── Confirmación antes de ejecutar STOP_HIT ───────────────────────────────
  // Una sola re-consulta tras delay. Si vuelven 0 órdenes → ejecutar.
  // Si hay error o aparecen órdenes → abortar (dudar siempre a favor del grid).
  private async handlePossibleStopHit(
    symbol: string,
    state: ReturnType<GridStateService['get']> & object,
  ): Promise<void> {
    this.logger.warn(
      `${symbol}: 0 órdenes + 0 posición — esperando ${STOP_HIT_CONFIRM_DELAY_MS}ms y confirmando...`,
    );
    await this.sleep(STOP_HIT_CONFIRM_DELAY_MS);

    const confirm = await this.fetchSymbol(symbol);

    if (confirm.fetchError !== null) {
      this.logger.warn(
        `${symbol}: confirmación STOP_HIT falló por error de API — abortando, estado sin cambios.`,
      );
      return;
    }

    if (
      confirm.openOrders.length > 0 ||
      Math.abs(confirm.positionAmt) >= 0.001
    ) {
      this.logger.warn(
        `${symbol}: falso STOP_HIT descartado — confirmación muestra` +
          ` ${confirm.openOrders.length} órdenes, pos=${confirm.positionAmt.toFixed(4)}.`,
      );
      return;
    }

    // Confirmado: grid cerrado externamente
    this.logger.warn(
      `${symbol}: ⚠️ GRID CERRADO EXTERNAMENTE — no hay órdenes ni posición en Binance.` +
        ` Transicionando a IDLE. RTs=${state.roundTrips} PnL=$${state.pnlAccumUSD.toFixed(2)}`,
    );

    const stopEvent: SgGridEvent = {
      ts: Date.now(),
      sym: symbol,
      event: 'STOP_HIT',
      stopPrice: state.stopPrice ?? 0,
    };
    this.gridState.appendGridEvent(stopEvent);
    this.capitalPool.release(symbol);
    this.gridState.set(symbol, {
      state: 'IDLE',
      config: null,
      levels: [],
      openedAt: null,
      pnlAccumUSD: state.pnlAccumUSD,
      roundTrips: state.roundTrips,
      stopOrderId: null,
      liqPrice: null,
      stopPrice: null,
      fillsLastTs: null,
      unpairedFills: [],
    });
  }

  // ─── Fetch helpers ────────────────────────────────────────────────────────────

  private async fetchSymbol(symbol: string): Promise<SymbolSnapshot> {
    try {
      const [openOrders, positions] = await Promise.all([
        this.getAuth<BinanceOrder[]>('/fapi/v1/openOrders', { symbol }),
        this.getAuth<BinancePosition[]>('/fapi/v2/positionRisk', { symbol }),
      ]);
      const p = positions.find((pos) => pos.symbol === symbol);
      const positionAmt = p ? parseFloat(p.positionAmt) : 0;
      return { symbol, openOrders, positionAmt, fetchError: null };
    } catch (e) {
      return {
        symbol,
        openOrders: [],
        positionAmt: 0,
        fetchError: (e as Error).message,
      };
    }
  }

  // Throttled parallel fetch: ejecuta `concurrency` símbolos a la vez
  private async fetchAllParallel(
    symbols: string[],
    concurrency: number,
  ): Promise<SymbolSnapshot[]> {
    const results: SymbolSnapshot[] = [];
    for (let i = 0; i < symbols.length; i += concurrency) {
      const batch = symbols.slice(i, i + concurrency);
      const batchResults = await Promise.all(
        batch.map((s) => this.fetchSymbol(s)),
      );
      results.push(...batchResults);
    }
    return results;
  }

  // ─── HTTP helper ──────────────────────────────────────────────────────────────

  private sign(params: Record<string, string | number>): string {
    const secret =
      process.env.SG_API_SECRET ?? process.env.BINANCE_API_SECRET ?? '';
    const query = new URLSearchParams(
      Object.entries(params).map(([k, v]) => [k, String(v)]),
    ).toString();
    return (
      query +
      '&signature=' +
      crypto.createHmac('sha256', secret).update(query).digest('hex')
    );
  }

  private getAuth<T>(
    endpoint: string,
    params: Record<string, string | number>,
  ): Promise<T> {
    const apiKey = process.env.SG_API_KEY ?? process.env.BINANCE_API_KEY ?? '';
    const query = this.sign({ ...params, timestamp: Date.now() });

    return new Promise((resolve, reject) => {
      https
        .get(
          {
            hostname: new URL(BASE_FAPI).hostname,
            path: `${endpoint}?${query}`,
            headers: { 'X-MBX-APIKEY': apiKey },
          },
          (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => {
              try {
                const parsed = JSON.parse(data);
                if (parsed.code && parsed.code < 0)
                  reject(new Error(`Binance ${parsed.code}: ${parsed.msg}`));
                else resolve(parsed);
              } catch {
                reject(new Error(`JSON parse error: ${data.slice(0, 200)}`));
              }
            });
          },
        )
        .on('error', reject);
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }
}
