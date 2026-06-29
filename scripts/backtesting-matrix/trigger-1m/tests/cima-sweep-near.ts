/**
 * trigger-1m/tests/cima-sweep-near.ts
 *
 * Sweep de tolerancia CIMA para NEARUSDT — últimos 90 días.
 * NEAR: volátil, resultados mixtos, fuerte compra reciente en SHORT.
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/cima-sweep-near.ts
 */

import { runToleranceSweep, printSweepResult, printComparativeSummary } from '../framework/sweep-engine';

const TO   = Date.now();
const FROM = TO - 90 * 86_400_000;

async function main() {
  console.log(`\nCIMA Tolerance Sweep — NEARUSDT | ${new Date(FROM).toISOString().slice(0,10)} → hoy`);

  const result = await runToleranceSweep({
    symbol: 'NEARUSDT',
    from:   FROM,
    to:     TO,
  });

  printSweepResult(result);

  // Resumen en los puntos clave
  console.log(`\n── Puntos clave para NEAR ───────────────────────────────────────────────────`);
  console.log(`   2.5pp es el candidato universal — ver si gate es VÁLIDO o débil`);
  console.log(`   Si SHORT WR >> LONG WR → señal de asimetría direccional en este período`);
  console.log(`   Si WR canceladas ≈ baseline WR → NEAR no tiene el patrón de rebote intra-vela`);
}

main().catch(console.error);
