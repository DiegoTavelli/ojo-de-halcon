/**
 * find-missing-symbols.ts
 * Encuentra símbolos USDT-M de Binance que no están en nuestro universo de 170
 * y tienen suficiente historia para backtesting (al menos desde 2021).
 */

import { fetchCandles } from '../framework/data/fetcher';

const OUR_UNIVERSE = new Set([
  'ETHUSDT','SOLUSDT','ZECUSDT','DOGEUSDT','WLDUSDT','STGUSDT','XRPUSDT','NEARUSDT',
  'RIFUSDT','BNBUSDT','1000PEPEUSDT','ADAUSDT','SUIUSDT','FILUSDT','XMRUSDT','DOTUSDT',
  'XLMUSDT','BCHUSDT','FETUSDT','AVAXUSDT','OPUSDT','ICPUSDT','LINKUSDT','INJUSDT',
  'LTCUSDT','AAVEUSDT','TRXUSDT','CRVUSDT','ENJUSDT','UNIUSDT','1000SHIBUSDT','APTUSDT',
  'CHZUSDT','SEIUSDT','ORDIUSDT','TIAUSDT','JTOUSDT','IDUSDT','HBARUSDT','ARBUSDT',
  'DASHUSDT','ALGOUSDT','PENDLEUSDT','ATOMUSDT','PYTHUSDT','ETCUSDT','1000BONKUSDT',
  'ICXUSDT','ARUSDT','ARKMUSDT','LDOUSDT','GALAUSDT','DYDXUSDT','RUNEUSDT','AXSUSDT',
  'MEMEUSDT','1000FLOKIUSDT','MOVRUSDT','APEUSDT','ZENUSDT','GRTUSDT','VETUSDT','COMPUSDT',
  'ENSUSDT','SANDUSDT','CAKEUSDT','ASTRUSDT','TLMUSDT','STXUSDT','AGLDUSDT','SNXUSDT',
  'GMTUSDT','TUSDT','LPTUSDT','TRBUSDT','KASUSDT','YGGUSDT','PEOPLEUSDT','EGLDUSDT',
  'ROSEUSDT','NEOUSDT','DUSKUSDT','ONTUSDT','KAVAUSDT','IOTAUSDT','BATUSDT','MANAUSDT',
  'SUSHIUSDT','CFXUSDT','STORJUSDT','XTZUSDT','IMXUSDT','THETAUSDT','QNTUSDT','JASMYUSDT',
  '1000SATSUSDT','SKLUSDT','HFTUSDT','MASKUSDT','SUPERUSDT','EDUUSDT','ACHUSDT','API3USDT',
  'BLURUSDT','MAGICUSDT','GTCUSDT','BIGTIMEUSDT','IOTXUSDT','ZRXUSDT','NFPUSDT','MINAUSDT',
  'ANKRUSDT','CTSIUSDT','ILVUSDT','RVNUSDT','JOEUSDT','1INCHUSDT','ALICEUSDT','ZILUSDT',
  'POLYXUSDT','QTUMUSDT','RLCUSDT','SFPUSDT','CYBERUSDT','XVGUSDT','SSVUSDT','ACEUSDT',
  'AUCTIONUSDT','RSRUSDT','DODOXUSDT','ETHWUSDT','COTIUSDT','CHRUSDT','KSMUSDT','SPELLUSDT',
  'LQTYUSDT','BICOUSDT','ARKUSDT','NMRUSDT','ONGUSDT','1000RATSUSDT','YFIUSDT','OGNUSDT',
  '1000XECUSDT','WOOUSDT','FLOWUSDT','IOSTUSDT','UMAUSDT','KNCUSDT','GASUSDT','BANDUSDT',
  'BSVUSDT','ARPAUSDT','BELUSDT','C98USDT','GMXUSDT','CKBUSDT','MAVUSDT','CELOUSDT',
  'ONEUSDT','BEAMXUSDT','MTLUSDT','WAXPUSDT','HOTUSDT','CELRUSDT','TWTUSDT','POWRUSDT',
  'XVSUSDT','BNTUSDT','STEEMUSDT',
]);

// Candidatos: símbolos no meme/stables que podrían tener historia pre-2022
const CANDIDATES = [
  'JSTUSDT','CTKUSDT','SLPUSDT','PUNDIXUSDT','SYNUSDT','GLMUSDT','FLUXUSDT','RPLUSDT',
  'RONINUSDT','METISUSDT','SUNUSDT','CVXUSDT','POLUSDT','CVCUSDT','SANTOSUSDT',
  'ASRUSDT','ALPINEUSDT','HIVEUSDT','DEXEUSDT','PHAUSDT','LITUSDT','SCRTUSDT',
  'ONDOUSDT','EIGENUSDT','RENDERUSDT','TONUSDT','TAOUSDT','ENAUSDT','JUPUSDT',
  'STRKUSDT','WUSDT','DYMUSDT','LSKUSDT','ALTUSDT','ZETAUSDT',
];

const FROM_2021 = new Date('2021-01-01').getTime();
const FROM_2022 = new Date('2022-01-01').getTime();
const FROM_2023 = new Date('2023-01-01').getTime();

async function main() {
  console.log('\nBuscando símbolos con historia suficiente...\n');
  console.log('Símbolo'.padEnd(20) + 'Primera vela    Historia    En universo');
  console.log('─'.repeat(65));

  const results: {sym: string, firstTs: number, days: number}[] = [];

  for (const sym of CANDIDATES) {
    if (OUR_UNIVERSE.has(sym)) {
      console.log(sym.padEnd(20) + '                            YA EN UNIVERSO');
      continue;
    }
    try {
      const candles = await fetchCandles(sym, '1d', new Date('2019-01-01').getTime(), Date.now(), false as any);
      if (candles.length < 30) {
        console.log(sym.padEnd(20) + 'insuficiente (<30 velas)');
        continue;
      }
      const firstTs = candles[0].ts;
      const days = candles.length;
      const firstDate = new Date(firstTs).toISOString().slice(0,10);
      const preIs = firstTs <= FROM_2022 ? '✓ pre-2022' : firstTs <= FROM_2023 ? '~ 2022-2023' : '✗ post-2023';
      console.log(sym.padEnd(20) + firstDate.padEnd(16) + String(days + 'd').padEnd(12) + preIs);
      results.push({ sym, firstTs, days });
    } catch (e) {
      console.log(sym.padEnd(20) + `ERROR: ${(e as Error).message}`);
    }
  }

  const goodCandidates = results.filter(r => r.firstTs <= FROM_2022 && r.days >= 200);
  console.log('\n══════════════════════════════════════════════════');
  console.log(`Candidatos con historia pre-2022 (suficiente IS): ${goodCandidates.length}`);
  console.log(goodCandidates.map(r => r.sym).join(', '));

  const medCandidates = results.filter(r => r.firstTs > FROM_2022 && r.firstTs <= FROM_2023 && r.days >= 150);
  console.log(`\nCandidatos 2022-2023 (IS parcial pero OOS completo): ${medCandidates.length}`);
  console.log(medCandidates.map(r => r.sym).join(', '));
}

main().catch(console.error);
