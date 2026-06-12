/**
 * binance-token-bucket.ts
 *
 * Singleton de módulo compartido entre fetcher.service.ts y grid-executor.service.ts.
 * Un solo contador de tokens para toda la IP — ambos sistemas respetan el mismo límite.
 *
 * Límite Binance Futures: 1200 req/min = 20 req/s.
 * Usamos 18 para dejar margen ante picos de latencia y llamadas esporádicas
 * de otros servicios (reconciler, regime-detector).
 *
 * Nota: fetcher.service.ts tenía su propia copia inline de este mismo algoritmo.
 * Ahora ambos importan desde aquí — el estado es compartido porque los módulos
 * de Node.js son singletons (una sola instancia por proceso).
 */

const BUCKET_RATE = 18;  // tokens recargados por segundo
const BUCKET_MAX  = 36;  // burst máximo (2s acumulados)

let bucketTokens    = BUCKET_MAX;
let bucketLastRefill = Date.now();
const bucketQueue: Array<() => void> = [];
let bucketDraining  = false;

function refillBucket(): void {
  const now     = Date.now();
  const elapsed = (now - bucketLastRefill) / 1000;
  bucketTokens  = Math.min(BUCKET_MAX, bucketTokens + elapsed * BUCKET_RATE);
  bucketLastRefill = now;
}

function drainQueue(): void {
  if (bucketDraining) return;
  bucketDraining = true;
  const step = (): void => {
    refillBucket();
    while (bucketQueue.length > 0 && bucketTokens >= 1) {
      bucketTokens -= 1;
      bucketQueue.shift()!();
    }
    if (bucketQueue.length > 0) {
      setTimeout(step, 55); // ~1/18s
    } else {
      bucketDraining = false;
    }
  };
  step();
}

/**
 * Espera hasta que haya un token disponible.
 * Llamar antes de cada request HTTP a Binance.
 * No descarta — encola y resuelve cuando haya cupo.
 */
export function acquireBinanceToken(): Promise<void> {
  refillBucket();
  if (bucketTokens >= 1) {
    bucketTokens -= 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    bucketQueue.push(resolve);
    drainQueue();
  });
}

/** Estado del bucket para diagnóstico */
export function getBucketStatus(): { tokens: number; queued: number } {
  refillBucket();
  return { tokens: Math.floor(bucketTokens), queued: bucketQueue.length };
}
