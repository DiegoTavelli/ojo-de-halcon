// Diagnóstico rápido: por qué LONG=0 en export S1
import { fetchCandles } from './framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from './framework/data/context-builder';
import { scanSignals } from './framework/engine/signal-scanner';
import { IC_TABLES } from '../motor/src/ic-matrix/ic-matrix.config';

function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}
function emaVote(distPct: number, dir: 'SHORT'|'LONG'): number {
  if (dir === 'SHORT') {
    if (distPct < -3) return +2; if (distPct < -1) return +1; if (distPct < 0) return 0; return -1;
  } else {
    if (distPct > 3) return +2; if (distPct > 1) return +1; if (distPct > -1) return 0; if (distPct > -3) return -1; return -2;
  }
}

async function main() {
  const FROM = Date.UTC(2024, 5, 1);
  const TO   = Date.UTC(2024, 9, 1); // solo 4 meses
  const CTX  = 60 * 86_400_000;
  const bars4h  = await fetchCandles('SOLUSDT', '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles('SOLUSDT', '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles('SOLUSDT', '15m', FROM - 8*3600_000, TO, false);
  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);
  const sigs = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    symbol: 'SOLUSDT', icTables: IC_TABLES as any,
  });
  const shorts = sigs.filter(s => s.dir === 'SHORT');
  const longs  = sigs.filter(s => s.dir === 'LONG');
  console.log(`Señales: SHORT=${shorts.length} LONG=${longs.length}`);
  // Muestra ctx4h de primeros 5 LONGs
  for (const sig of longs.slice(0, 5)) {
    const ctx4h = sig.ctx4h as any;
    const mv = macdVote(ctx4h.macdHist ?? 0, ctx4h.macdSlope ?? 0, 'LONG');
    const ev = emaVote(ctx4h.ema4hDistPct ?? 0, 'LONG');
    console.log(`LONG ts=${new Date(sig.ts).toISOString().slice(0,16)} macdHist=${ctx4h.macdHist?.toFixed(2)} slope=${ctx4h.macdSlope?.toFixed(2)} ema%=${ctx4h.ema4hDistPct?.toFixed(2)} | mv=${mv} ev=${ev} sum=${mv+ev}`);
  }
  // Distribución de scores LONG
  const dist: Record<number,number> = {};
  for (const sig of longs) {
    const ctx4h = sig.ctx4h as any;
    const score = macdVote(ctx4h.macdHist ?? 0, ctx4h.macdSlope ?? 0, 'LONG') + emaVote(ctx4h.ema4hDistPct ?? 0, 'LONG');
    dist[score] = (dist[score] ?? 0) + 1;
  }
  console.log('Score dist LONG:', JSON.stringify(dist));
  const pass = longs.filter(sig => {
    const ctx4h = sig.ctx4h as any;
    return macdVote(ctx4h.macdHist ?? 0, ctx4h.macdSlope ?? 0, 'LONG') + emaVote(ctx4h.ema4hDistPct ?? 0, 'LONG') >= 2;
  });
  console.log(`LONGs con score≥2: ${pass.length}`);
}
main().catch(e => console.error(e.message));
