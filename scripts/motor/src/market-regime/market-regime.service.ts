import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type MarketRegime =
  | 'bull_confirmed' // precio sube fuerte + greed alto
  | 'recovery' // precio sube pero sentimiento aún temeroso (rally con desconfianza)
  | 'lateral' // sin tendencia clara
  | 'fear' // sentimiento bajista, precio lateral/bajando levemente
  | 'bear_confirmed' // precio cae + miedo alto
  | 'capitulation' // extremo: precio cae fuerte + extreme fear
  | 'unknown'; // fetch fallido — no bloquea nada

export interface MarketRegimeSnapshot {
  regime: MarketRegime;
  fng_value: number | null;
  fng_label: string | null;
  btc_change_30d: number | null;
  btc_dominance: number | null;
  market_cap_change_24h: number | null;
  fetched_at: number;
}

// ─── Cache ────────────────────────────────────────────────────────────────────

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hora — dato diario, no necesita más frecuencia

// ─── URLs ────────────────────────────────────────────────────────────────────

const FNG_URL = 'https://api.alternative.me/fng/?limit=1';
// price_change_percentage_30d + market_data liviano
const CG_BTC_URL =
  'https://api.coingecko.com/api/v3/coins/bitcoin?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false&sparkline=false';
const CG_GLOBAL_URL = 'https://api.coingecko.com/api/v3/global';

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class MarketRegimeService {
  private readonly logger = new Logger(MarketRegimeService.name);
  private cache: MarketRegimeSnapshot | null = null;

  /**
   * Devuelve el snapshot de régimen de mercado.
   * Cachea 1h — si ambas APIs fallan devuelve regime='unknown' sin lanzar error.
   */
  async getSnapshot(): Promise<MarketRegimeSnapshot> {
    if (this.cache && Date.now() - this.cache.fetched_at < CACHE_TTL_MS) {
      return this.cache;
    }

    const [fng, btc, global_] = await Promise.allSettled([
      this.fetchFng(),
      this.fetchBtcChange30d(),
      this.fetchGlobal(),
    ]);

    const fngValue = fng.status === 'fulfilled' ? fng.value.value : null;
    const fngLabel = fng.status === 'fulfilled' ? fng.value.label : null;
    const btcChange30d = btc.status === 'fulfilled' ? btc.value : null;
    const btcDominance =
      global_.status === 'fulfilled' ? global_.value.btc_dominance : null;
    const marketCapChange24h =
      global_.status === 'fulfilled'
        ? global_.value.market_cap_change_24h
        : null;

    const regime = this.calcRegime(fngValue, btcChange30d);

    const snapshot: MarketRegimeSnapshot = {
      regime,
      fng_value: fngValue,
      fng_label: fngLabel,
      btc_change_30d: btcChange30d,
      btc_dominance: btcDominance,
      market_cap_change_24h: marketCapChange24h,
      fetched_at: Date.now(),
    };

    this.cache = snapshot;
    this.logger.log(
      `Régimen: ${regime} | F&G=${fngValue ?? 'N/A'} (${fngLabel ?? '?'}) | BTC 30d=${btcChange30d?.toFixed(1) ?? 'N/A'}% | dom=${btcDominance?.toFixed(1) ?? 'N/A'}%`,
    );

    return snapshot;
  }

  // ─── Lógica de régimen ────────────────────────────────────────────────────

  private calcRegime(fng: number | null, btc30d: number | null): MarketRegime {
    if (fng === null && btc30d === null) return 'unknown';

    // Solo F&G disponible
    if (btc30d === null) {
      if (fng! >= 70) return 'bull_confirmed';
      if (fng! >= 55) return 'recovery';
      if (fng! >= 45) return 'lateral';
      if (fng! >= 25) return 'fear';
      return 'capitulation';
    }

    // Solo BTC 30d disponible
    if (fng === null) {
      if (btc30d > 15) return 'bull_confirmed';
      if (btc30d > 3) return 'recovery';
      if (btc30d >= -5) return 'lateral';
      if (btc30d >= -15) return 'bear_confirmed';
      return 'capitulation';
    }

    // Ambos disponibles — combinación
    if (btc30d > 8 && fng >= 55) return 'bull_confirmed';
    if (btc30d > 3 && fng < 45) return 'recovery'; // sube con miedo = rally con desconfianza
    if (btc30d > 3 && fng >= 45) return 'recovery'; // sube con neutral = recuperación
    if (btc30d >= -5 && btc30d <= 8) return 'lateral';
    if (btc30d < -15 && fng < 25) return 'capitulation';
    if (btc30d < -5 && fng < 35) return 'bear_confirmed';
    if (fng < 35) return 'fear';
    return 'lateral';
  }

  // ─── Fetchers HTTP ────────────────────────────────────────────────────────

  private fetchFng(): Promise<{ value: number; label: string }> {
    return this.get(FNG_URL).then((raw) => {
      const data = (raw as any).data?.[0];
      if (!data) throw new Error('F&G: formato inesperado');
      return {
        value: parseInt(data.value as string, 10),
        label: data.value_classification as string,
      };
    });
  }

  private fetchBtcChange30d(): Promise<number> {
    return this.get(CG_BTC_URL).then((raw) => {
      const change = (raw as any).market_data
        ?.price_change_percentage_30d as number;
      if (typeof change !== 'number') throw new Error('CG BTC: sin 30d');
      return change;
    });
  }

  private fetchGlobal(): Promise<{
    btc_dominance: number;
    market_cap_change_24h: number;
  }> {
    return this.get(CG_GLOBAL_URL).then((raw) => {
      const d = (raw as any).data;
      return {
        btc_dominance: d.market_cap_percentage?.btc as number,
        market_cap_change_24h: d.market_cap_change_percentage_24h_usd as number,
      };
    });
  }

  private get(url: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      https
        .get(url, { headers: { 'User-Agent': 'ColibriMotor/1.0' } }, (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              reject(new Error(`JSON parse: ${(e as Error).message}`));
            }
          });
        })
        .on('error', reject);
    });
  }
}
