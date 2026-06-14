/**
 * grid-reconciler.service.ts
 *
 * Reconciliación al arranque: compara grids.json contra Binance.
 *
 * Problema: si el proceso cae con grids NEUTRAL_ACTIVE, al reiniciar
 * grids.json puede tener orderIds que ya no existen en Binance
 * (ejecutados, cancelados, o liquidados durante el downtime).
 *
 * Qué hace al arrancar:
 *   1. Para cada símbolo en estado NEUTRAL_ACTIVE o TRENDING_ACTIVE:
 *      a. Consulta las órdenes abiertas reales en Binance (/fapi/v1/openOrders)
 *      b. Consulta posición abierta (/fapi/v2/positionRisk)
 *      c. Compara contra grids.json
 *   2. Si Binance no tiene ninguna orden del grid → el grid fue cerrado externamente
 *      (liquidación, stop ejecutado, cierre manual) → fuerza transición a IDLE + release capital
 *   3. Si Binance tiene órdenes del grid pero el state no las refleja → actualiza orderIds
 *   4. Logs claros para que el operador sepa exactamente qué se detectó
 *
 * La reconciliación NO cancela ni coloca órdenes — solo observa y actualiza el estado.
 * El dailyScan posterior decide si reabrir o no.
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

// ─── Config de entorno (igual que grid-executor) ─────────────────────────────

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

@Injectable()
export class GridReconcilerService implements OnModuleInit {
  private readonly logger = new Logger(GridReconcilerService.name);

  constructor(
    private readonly gridState: GridStateService,
    private readonly capitalPool: CapitalPoolService,
  ) {}

  async onModuleInit(): Promise<void> {
    // Pequeño delay para que otros servicios arranquen primero
    await this.sleep(3000);
    await this.reconcileAll();
  }

  async reconcileAll(): Promise<void> {
    this.logger.log('Iniciando reconciliación de grids con Binance...');

    for (const symbol of SG_ACTIVE_SYMBOLS) {
      try {
        await this.reconcileSymbol(symbol);
      } catch (e) {
        this.logger.error(
          `${symbol}: error en reconciliación — ${(e as Error).message}`,
        );
      }
    }

    this.logger.log('Reconciliación completada');
  }

  private async reconcileSymbol(symbol: string): Promise<void> {
    const state = this.gridState.get(symbol);
    if (!state) return;

    // Solo reconciliar grids activos
    if (state.state !== 'NEUTRAL_ACTIVE' && state.state !== 'TRENDING_ACTIVE') {
      return;
    }

    const usdcSym = symbol;

    // Consultar órdenes abiertas en Binance
    let openOrders: BinanceOrder[];
    try {
      openOrders = await this.getAuth<BinanceOrder[]>('/fapi/v1/openOrders', {
        symbol: usdcSym,
      });
    } catch (e) {
      this.logger.warn(
        `${symbol}: no se pudo consultar openOrders — ${(e as Error).message}`,
      );
      return;
    }

    // Consultar posición abierta
    let positions: BinancePosition[];
    try {
      positions = await this.getAuth<BinancePosition[]>(
        '/fapi/v2/positionRisk',
        {
          symbol: usdcSym,
        },
      );
    } catch {
      positions = [];
    }

    const position = positions.find((p) => p.symbol === usdcSym);
    const positionAmt = position ? parseFloat(position.positionAmt) : 0;

    // Verificar si los orderIds del estado existen en Binance
    const stateOrderIds = new Set(
      state.levels
        .filter((l) => l.orderId !== null)
        .map((l) => String(l.orderId)),
    );
    const binanceOrderIds = new Set(openOrders.map((o) => String(o.orderId)));

    const matchingOrders = [...stateOrderIds].filter((id) =>
      binanceOrderIds.has(id),
    );
    const orphanedInState = [...stateOrderIds].filter(
      (id) => !binanceOrderIds.has(id),
    );

    this.logger.log(
      `${symbol}: estado=${state.state} | ` +
        `órdenes en estado=${stateOrderIds.size} | ` +
        `órdenes en Binance=${openOrders.length} | ` +
        `coinciden=${matchingOrders.length} | ` +
        `huérfanas=${orphanedInState.length} | ` +
        `posición=${positionAmt.toFixed(4)}`,
    );

    // ── Caso 1: grid activo pero sin órdenes ni posición en Binance ──────────
    // El grid fue cerrado externamente (liquidación, stop, cierre manual)
    if (openOrders.length === 0 && Math.abs(positionAmt) < 0.001) {
      this.logger.warn(
        `${symbol}: ⚠️ GRID CERRADO EXTERNAMENTE — no hay órdenes ni posición en Binance. ` +
          `Transicionando a IDLE y liberando capital. ` +
          `RTs acumulados preservados: ${state.roundTrips} / PnL: $${state.pnlAccumUSD.toFixed(2)}`,
      );

      // Registrar la divergencia en el JSONL antes de resetear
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
        // Preservar pnl y rts acumulados — no perder el historial en memoria
        pnlAccumUSD: state.pnlAccumUSD,
        roundTrips: state.roundTrips,
        stopOrderId: null,
        liqPrice: null,
        stopPrice: null,
        fillsLastTs: null,
        unpairedFills: [],
      });
      return;
    }

    // ── Caso 2: hay órdenes en Binance pero no coinciden con el estado ────────
    // Puede ocurrir si el proceso reinició después de un openGrid parcial
    if (openOrders.length > 0 && matchingOrders.length === 0) {
      this.logger.warn(
        `${symbol}: ⚠️ DESINCRONIZACIÓN — Binance tiene ${openOrders.length} órdenes ` +
          `pero ninguna coincide con el estado. Actualizando orderIds.`,
      );

      // Actualizar niveles con los orderIds reales de Binance (por precio)
      const updatedLevels = state.levels.map((lv) => {
        const matching = openOrders.find((o) => {
          const binancePrice = parseFloat(o.price);
          return (
            o.side === lv.side &&
            Math.abs(binancePrice / lv.price - 1) < 0.001 &&
            o.status === 'NEW'
          );
        });
        if (matching) {
          return { ...lv, orderId: String(matching.orderId) };
        }
        return lv;
      });

      this.gridState.set(symbol, { levels: updatedLevels });
      this.logger.log(`${symbol}: orderIds actualizados desde Binance`);
      return;
    }

    // ── Caso 3: todo OK — órdenes coinciden ──────────────────────────────────
    if (matchingOrders.length > 0) {
      this.logger.log(
        `${symbol}: ✅ Estado consistente con Binance (${matchingOrders.length} órdenes activas)`,
      );
    }
  }

  // ─── HTTP helper ─────────────────────────────────────────────────────────────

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
