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

// ─── Estilos terminal ─────────────────────────────────────────────────────────

const R = '\x1b[0m';
const B = '\x1b[1m';
const DIM = '\x1b[2m';
const CYN = '\x1b[36m'; // cyan — régimen
const GRN = '\x1b[32m'; // verde — T1+ET activo
const BLU = '\x1b[34m'; // azul — BB_DUAL activo
const YEL = '\x1b[33m'; // amarillo — zona gris (ambos)
const GRY = '\x1b[90m'; // gris — deshabilitado

function zoneLabel(zone: ColibriZone): string {
  switch (zone) {
    case 'T1ET_ONLY':
      return `${GRN}${B}T1+ET  EXCLUSIVO${R}`;
    case 'T1ET_PREFERRED':
      return `${YEL}${B}T1+ET + BB_DUAL  (zona gris — T1+ET preferido)${R}`;
    case 'BBDUAL_PREFERRED':
      return `${YEL}${B}T1+ET + BB_DUAL  (zona gris — BB_DUAL preferido)${R}`;
    case 'BBDUAL_ONLY':
      return `${BLU}${B}BB_DUAL EXCLUSIVO${R}`;
  }
}

function zoneIcon(zone: ColibriZone): string {
  switch (zone) {
    case 'T1ET_ONLY':
      return '🟢';
    case 'T1ET_PREFERRED':
      return '🟡';
    case 'BBDUAL_PREFERRED':
      return '🟡';
    case 'BBDUAL_ONLY':
      return '🔵';
  }
}

function strategyLines(zone: ColibriZone): string[] {
  const lines: string[] = [];
  const t1Active = zone !== 'BBDUAL_ONLY';
  const bbActive = zone !== 'T1ET_ONLY';
  lines.push(
    `${CYN}|${R}  ${t1Active ? GRN : GRY}T1+ET     ${t1Active ? '✅ ACTIVO ' : '❌ INACTIVO'}${R}` +
      `   ${DIM}(momentum post-squeeze, failure swing RSI)${R}`,
  );
  lines.push(
    `${CYN}|${R}  ${bbActive ? BLU : GRY}BB_DUAL   ${bbActive ? '✅ ACTIVO ' : '❌ INACTIVO'}${R}` +
      `   ${DIM}(mean-reversion lateral, toque de banda)${R}`,
  );
  return lines;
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
  /** Zona emitida por última vez en el log — detecta cambios */
  private readonly lastLoggedZone = new Map<string, ColibriZone>();

  constructor(private readonly squeeze: SqueezeService) {}

  // ─── Bloque general de startup ───────────────────────────────────────────

  private emitStartupSummary(
    snapshots: Array<{ symbol: string; ci14: number; zone: ColibriZone }>,
  ): void {
    const W = 66;
    const sep = '─'.repeat(W);

    const byZone: Record<ColibriZone, string[]> = {
      T1ET_ONLY: [],
      T1ET_PREFERRED: [],
      BBDUAL_PREFERRED: [],
      BBDUAL_ONLY: [],
    };
    for (const { symbol, zone } of snapshots) {
      byZone[zone].push(symbol.replace('USDT', ''));
    }

    const t1Count = snapshots.filter((s) => s.zone !== 'BBDUAL_ONLY').length;
    const bbCount = snapshots.filter((s) => s.zone !== 'T1ET_ONLY').length;
    const total = snapshots.length;

    const fmtGroup = (zone: ColibriZone, syms: string[]): string[] => {
      if (!syms.length) return [];
      return [
        `${CYN}|${R}  ${zoneIcon(zone)} ${zoneLabel(zone)}`,
        `${CYN}|${R}     ${DIM}${syms.join('  ')}${R}`,
      ];
    };

    const lines: string[] = [
      `${CYN}┌─ 🐦 COLIBRÍ — RÉGIMEN INICIAL ${'─'.repeat(W - 31)}┐${R}`,
      `${CYN}|${R}  ${DIM}CI < 50 → T1ET  │  50-56 → gris T1ET  │  56-62 → gris BB  │  > 62 → BB_DUAL${R}`,
      `${CYN}|${R}  ${DIM}${'─'.repeat(W - 2)}${R}`,
      ...fmtGroup('T1ET_ONLY', byZone.T1ET_ONLY),
      ...fmtGroup('T1ET_PREFERRED', byZone.T1ET_PREFERRED),
      ...fmtGroup('BBDUAL_PREFERRED', byZone.BBDUAL_PREFERRED),
      ...fmtGroup('BBDUAL_ONLY', byZone.BBDUAL_ONLY),
      `${CYN}|${R}  ${DIM}${'─'.repeat(W - 2)}${R}`,
      `${CYN}|${R}  ${GRN}T1+ET   ✅ activo en ${t1Count}/${total} símbolos${R}`,
      `${CYN}|${R}  ${BLU}BB_DUAL ✅ activo en ${bbCount}/${total} símbolos${R}`,
      `${CYN}└${sep}┘${R}`,
      `${DIM}  ALERT:COLIBRI:REGIME_STARTUP t1et=${t1Count} bb_dual=${bbCount} total=${total}${R}`,
    ];
    process.stdout.write(lines.join('\n') + '\n');
  }

  // ─── Bloque de cambio individual ─────────────────────────────────────────

  private emitChangeBlock(
    symbol: string,
    ci14: number,
    zone: ColibriZone,
    prev: ColibriZone,
  ): void {
    const W = 66;
    const sep = '─'.repeat(W);
    const lines: string[] = [
      `${CYN}┌─ ${zoneIcon(zone)} COLIBRÍ — CAMBIO DE RÉGIMEN ${'─'.repeat(W - 33)}┐${R}`,
      `${CYN}|${R}  ${B}${symbol}${R}  CI14=${B}${ci14.toFixed(1)}${R}`,
      `${CYN}|${R}  ${DIM}${prev}${R}  →  ${zoneLabel(zone)}`,
      `${CYN}|${R}  ${DIM}${'─'.repeat(W - 2)}${R}`,
      ...strategyLines(zone),
      `${CYN}└${sep}┘${R}`,
      `${DIM}  ALERT:COLIBRI:REGIME_CHANGE sym=${symbol} ci14=${ci14.toFixed(1)} prev=${prev} zone=${zone}${R}`,
    ];
    process.stdout.write(lines.join('\n') + '\n');
  }

  /**
   * Un único bloque resumen al arrancar — todos los símbolos agrupados por zona.
   */
  async logAllRegimes(symbols: string[]): Promise<void> {
    const snapshots: Array<{
      symbol: string;
      ci14: number;
      zone: ColibriZone;
    }> = [];
    for (const symbol of symbols) {
      try {
        const { ci14, zone } = await this.getSnapshot(symbol);
        snapshots.push({ symbol, ci14, zone });
        this.lastLoggedZone.set(symbol, zone);
      } catch {
        // no bloquear el arranque
      }
    }
    if (snapshots.length) this.emitStartupSummary(snapshots);
  }

  /**
   * Por cada señal: si la zona del símbolo cambió, emite el bloque de cambio individual.
   */
  async checkAndLogChange(symbol: string): Promise<void> {
    try {
      const { ci14, zone } = await this.getSnapshot(symbol);
      const prev = this.lastLoggedZone.get(symbol);
      if (prev !== undefined && prev !== zone) {
        this.emitChangeBlock(symbol, ci14, zone, prev);
        this.lastLoggedZone.set(symbol, zone);
      } else if (prev === undefined) {
        this.lastLoggedZone.set(symbol, zone);
      }
    } catch {
      // no bloquear el flujo de señal
    }
  }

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
