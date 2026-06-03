import { Injectable, Logger } from '@nestjs/common';
import { SqueezeService } from '../../squeeze/squeeze.service';
import { ciToZone, type ColibriZone } from './zone-router';

// ─── Cache ────────────────────────────────────────────────────────────────────

const CACHE_TTL_MS = 60_000; // 60s — mismo ciclo que el scanner

interface RegimeEntry {
  ci14: number;
  zone: ColibriZone;
  updatedAt: number;
}

// ─── Service ──────────────────────────────────────────────────────────────────

/**
 * Mantiene el régimen CI14 por símbolo.
 * Cache lazy con TTL 60s — actualiza al primer getZone() del ciclo, luego sirve desde cache.
 * Usa SqueezeService (ya en el motor) sin consulta HTTP extra.
 */
@Injectable()
export class ColibriRegimeService {
  private readonly logger = new Logger(ColibriRegimeService.name);
  private readonly cache = new Map<string, RegimeEntry>();

  constructor(private readonly squeeze: SqueezeService) {}

  /**
   * Retorna la zona CI actual del símbolo.
   * Si el cache está fresco (< 60s) lo devuelve sin fetch.
   * Si falla el fetch devuelve zona 'T1ET_PREFERRED' como fallback seguro (ambos modelos aceptados).
   */
  async getZone(symbol: string): Promise<ColibriZone> {
    const cached = this.cache.get(symbol);
    if (cached && Date.now() - cached.updatedAt < CACHE_TTL_MS) {
      return cached.zone;
    }

    try {
      const result = await this.squeeze.getSeries({ symbol, limit: 60 });
      const zone = ciToZone(result.ci14);
      this.cache.set(symbol, {
        ci14: result.ci14,
        zone,
        updatedAt: Date.now(),
      });
      this.logger.debug(
        `[${symbol}] CI14=${result.ci14.toFixed(1)} → zone=${zone}`,
      );
      return zone;
    } catch (err) {
      this.logger.warn(
        `[${symbol}] SqueezeService fetch failed: ${(err as Error).message} — fallback T1ET_PREFERRED`,
      );
      return 'T1ET_PREFERRED';
    }
  }

  /**
   * Retorna el CI14 y la zona actuales (para logging en colibri.service.ts).
   */
  async getSnapshot(
    symbol: string,
  ): Promise<{ ci14: number; zone: ColibriZone }> {
    const zone = await this.getZone(symbol);
    const entry = this.cache.get(symbol);
    return { ci14: entry?.ci14 ?? -1, zone };
  }
}
