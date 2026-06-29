/**
 * Encuentra la semana con más señales M1A+CIMA en SOLUSDT para el test de trigger 1m real.
 */
import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;
const MS_W = 7 * 24 * 3_600_000;

async function main() {
  console.log('Escaneando señales SOLUSDT...');
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles('SOLUSDT', '15m', FROM - CTX, TO),
    fetchCandles('SOLUSDT', '1h',  FROM - CTX, TO),
    fetchCandles('SOLUSDT', '4h',  FROM - CTX, TO),
  ]);
  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
    .filter(s => s.mechanism === 'M1A' || s.mechanism === 'CIMA');

  console.log(`Total señales: ${sigs.length}\n`);

  // Agrupar por semana (lunes UTC)
  const weeks = new Map<number, typeof sigs>();
  for (const s of sigs) {
    const d    = new Date(s.ts);
    const day  = d.getUTCDay(); // 0=dom
    const mon  = s.ts - ((day === 0 ? 6 : day - 1) * 86_400_000)
               - (d.getUTCHours() * 3_600_000)
               - (d.getUTCMinutes() * 60_000)
               - (d.getUTCSeconds() * 1_000)
               - d.getUTCMilliseconds();
    if (!weeks.has(mon)) weeks.set(mon, []);
    weeks.get(mon)!.push(s);
  }

  // Top 10 semanas
  const sorted = [...weeks.entries()].sort((a, b) => b[1].length - a[1].length);
  console.log('TOP 10 SEMANAS POR SEÑALES:');
  console.log('  Semana (lunes UTC)          n   M1A  CIMA  SHORT  LONG');
  console.log('  ' + '-'.repeat(56));
  for (const [wk, ws] of sorted.slice(0, 10)) {
    const date  = new Date(wk).toISOString().slice(0, 10);
    const m1a   = ws.filter(s => s.mechanism === 'M1A').length;
    const cima  = ws.filter(s => s.mechanism === 'CIMA').length;
    const short = ws.filter(s => s.dir === 'SHORT').length;
    const long_ = ws.filter(s => s.dir === 'LONG').length;
    console.log(`  ${date}    ${ws.length.toString().padStart(4)}  ${m1a.toString().padStart(4)} ${cima.toString().padStart(5)}  ${short.toString().padStart(5)} ${long_.toString().padStart(5)}`);
  }
  console.log('\nUSAR LA SEMANA CON MÁS SEÑALES PARA EL TEST DE TRIGGER 1M.');
}
main().catch(console.error);
