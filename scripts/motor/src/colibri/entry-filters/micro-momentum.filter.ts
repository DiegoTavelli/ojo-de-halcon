import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as https from 'https';
import type { IEntryFilter, EntryFilterResult } from './entry-filter.interface';

// ─── Tipos internos ───────────────────────────────────────────────────────────

interface Candle {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// ─── Constantes ───────────────────────────────────────────────────────────────

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

const BUFFER_SIZE = 8; // velas 1m a mantener en memoria
const REFRESH_MS = 30_000; // refrescar cada 30s
const MIN_CANDLES = 3; // mínimo para evaluar reglas

// ─── Filtro ───────────────────────────────────────────────────────────────────

@Injectable()
export class MicroMomentumFilter
  implements IEntryFilter, OnModuleInit, OnModuleDestroy
{
  readonly name = 'MicroMomentum1m';
  private readonly logger = new Logger(MicroMomentumFilter.name);

  // symbol → últimas BUFFER_SIZE velas 1m
  private buffer = new Map<string, Candle[]>();
  private timer: NodeJS.Timeout | null = null;

  onModuleInit(): void {
    // El buffer empieza vacío — se popula en el primer evaluate() de cada símbolo.
    // El timer corre cada 30s y refresca todos los símbolos ya trackeados.
    this.timer = setInterval(() => void this.refreshAll(), REFRESH_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  async evaluate(
    symbol: string,
    direction: 'SHORT' | 'LONG',
  ): Promise<EntryFilterResult> {
    // Fetch inmediato si el símbolo no tiene buffer todavía
    if (!this.buffer.has(symbol)) {
      await this.refreshSymbol(symbol);
    }

    const candles = this.buffer.get(symbol) ?? [];

    if (candles.length < MIN_CANDLES) {
      // Sin datos suficientes: no bloquear, loguear y pasar
      this.logger.warn(
        `[${symbol}] Buffer insuficiente (${candles.length} velas) — PASS sin filtro`,
      );
      return { pass: true, tag: 'PASS', reason: 'buffer_insuficiente' };
    }

    return this.applyRules(symbol, direction, candles);
  }

  // ─── Reglas ───────────────────────────────────────────────────────────────

  private applyRules(
    symbol: string,
    direction: 'SHORT' | 'LONG',
    candles: Candle[],
  ): EntryFilterResult {
    const last3 = candles.slice(-3);
    const last8 = candles;

    // ── Regla 1: mayoría de velas en la dirección correcta ───────────────────
    // SHORT: necesita ≥2 rojas de las últimas 3 (precio cayendo = rechazo activo)
    // LONG:  necesita ≥2 verdes de las últimas 3 (precio subiendo = rebote activo)
    const correctCandles = last3.filter((c) =>
      direction === 'SHORT' ? c.close < c.open : c.close > c.open,
    ).length;

    if (correctCandles < 2) {
      return {
        pass: false,
        tag: 'ABORT',
        reason: `regla1: solo ${correctCandles}/3 velas en dirección ${direction}`,
        meta: { correctCandles, direction },
      };
    }

    // ── Regla 2: sin vela explosiva en contra ────────────────────────────────
    // Una vela grande contra nuestra dirección = momentum real, no rebote
    const avgBody =
      last8.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / last8.length;
    const last2 = candles.slice(-2);

    for (const c of last2) {
      const body = Math.abs(c.close - c.open);
      const isAgainst =
        direction === 'SHORT' ? c.close > c.open : c.close < c.open;
      if (isAgainst && body > 2 * avgBody) {
        return {
          pass: false,
          tag: 'ABORT',
          reason: `regla2: vela explosiva en contra (body=${body.toFixed(4)} > 2×avg=${avgBody.toFixed(4)})`,
          meta: { body, avgBody, direction },
        };
      }
    }

    // ── Regla 3: volumen creciente en velas contrarias = momentum en contra ──
    // SHORT: si las últimas 2 velas son verdes con vol[n] > vol[n-1] → pump activo
    // LONG:  si las últimas 2 velas son rojas con vol[n] > vol[n-1]  → dump activo
    const [prev, last] = candles.slice(-2);
    const lastIsAgainst =
      direction === 'SHORT' ? last.close > last.open : last.close < last.open;
    const prevIsAgainst =
      direction === 'SHORT' ? prev.close > prev.open : prev.close < prev.open;

    if (lastIsAgainst && prevIsAgainst && last.volume > prev.volume) {
      return {
        pass: false,
        tag: 'ABORT',
        reason: `regla3: volumen creciente en velas contrarias (${prev.volume.toFixed(0)} → ${last.volume.toFixed(0)})`,
        meta: { prevVolume: prev.volume, lastVolume: last.volume, direction },
      };
    }

    // ── Confirmaciones (no bloquean, se loguean como meta) ───────────────────
    const lastCandle = candles[candles.length - 1];
    const range = lastCandle.high - lastCandle.low;
    let mechaConfirm = false;

    if (range > 0) {
      if (direction === 'SHORT') {
        // Mecha superior > 60% del rango = rechazo claro en la última vela 1m
        const upperWick =
          lastCandle.high - Math.max(lastCandle.open, lastCandle.close);
        mechaConfirm = upperWick / range > 0.6;
      } else {
        // Mecha inferior > 60% del rango = soporte sosteniendo
        const lowerWick =
          Math.min(lastCandle.open, lastCandle.close) - lastCandle.low;
        mechaConfirm = lowerWick / range > 0.6;
      }
    }

    const R = '\x1b[0m', B = '\x1b[1m', GRN = '\x1b[32m', DIM = '\x1b[2m', YLW = '\x1b[33m';
    process.stdout.write(
      `${GRN}┌─ ✅ MICRO MOMENTUM OK ───────────────────────────┐${R}\n` +
      `${GRN}|${R}  ${B}${symbol}${R}  ${direction}  ${correctCandles}/3 velas OK${mechaConfirm ? `  ${YLW}mecha confirm${R}` : `  ${DIM}sin mecha confirm${R}`}\n` +
      `${GRN}└───────────────────────────────────────────────────┘${R}\n`,
    );
    return {
      pass: true,
      tag: 'PASS',
      reason: `regla1:${correctCandles}/3 OK`,
      meta: { correctCandles, mechaConfirm, avgBody },
    };
  }

  // ─── Buffer management ────────────────────────────────────────────────────

  private async refreshAll(): Promise<void> {
    const symbols = Array.from(this.buffer.keys());
    await Promise.allSettled(symbols.map((s) => this.refreshSymbol(s)));
  }

  async refreshSymbol(symbol: string): Promise<void> {
    try {
      const candles = await this.fetchKlines(symbol);
      this.buffer.set(symbol, candles);
    } catch (err) {
      this.logger.warn(
        `[${symbol}] Error refrescando buffer 1m: ${(err as Error).message}`,
      );
    }
  }

  private fetchKlines(symbol: string): Promise<Candle[]> {
    return new Promise((resolve, reject) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=1m&limit=${BUFFER_SIZE}`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              // Binance klines: [openTime, open, high, low, close, volume, ...]
              const rows = JSON.parse(raw) as [
                number,
                string,
                string,
                string,
                string,
                string,
                ...unknown[],
              ][];
              const candles: Candle[] = rows.map((r) => ({
                open: parseFloat(r[1]),
                high: parseFloat(r[2]),
                low: parseFloat(r[3]),
                close: parseFloat(r[4]),
                volume: parseFloat(r[5]),
              }));
              resolve(candles);
            } catch (e) {
              reject(e);
            }
          });
        })
        .on('error', reject);
    });
  }
}
