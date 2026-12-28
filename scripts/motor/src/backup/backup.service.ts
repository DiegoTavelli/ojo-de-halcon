/**
 * backup.service.ts
 *
 * Corre a las 00:05 ART todos los días.
 * Copia los archivos de datos del día anterior a data/backups/YYYY-MM-DD/.
 * Los backups están en .gitignore — no se versionan pero sobreviven reinicios.
 *
 * Archivos respaldados:
 *   - history/YYYY-MM-DD.jsonl            ← historial IC Matrix
 *   - live-operations/matrix/trades/      ← trades diarios IC Matrix
 *   - smart-grid/grids-YYYY-MM-DD.jsonl   ← eventos Smart Grid
 *   - smart-grid/grids.json               ← estado actual Smart Grid
 *   - smart-grid/pool.json                ← pool Smart Grid
 *   - capital-state.json                  ← estado de capital
 */

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

const DATA_DIR = path.resolve(__dirname, '../../../../scripts/motor/data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

@Injectable()
export class BackupService implements OnModuleInit {
  private readonly logger = new Logger(BackupService.name);
  private timer: NodeJS.Timeout | null = null;

  onModuleInit(): void {
    this.scheduleNext();
  }

  private scheduleNext(): void {
    const msUntilNext = this.msUntilNextRun();
    this.logger.log(
      `Backup programado en ${Math.round(msUntilNext / 60000)}min (00:01 ART)`,
    );
    this.timer = setTimeout(() => {
      this.runBackup();
      this.scheduleNext();
    }, msUntilNext);
  }

  /** Milisegundos hasta las 00:01 ART del día siguiente */
  private msUntilNextRun(): number {
    const nowUtc = Date.now();
    const nowArt = new Date(nowUtc - 3 * 3600 * 1000);

    // Próximo 00:01 ART = próximo 03:01 UTC
    const next = new Date(nowArt);
    next.setUTCHours(0, 1, 0, 0);
    // Si ya pasaron las 00:05 ART de hoy, apuntar al día siguiente
    if (nowArt.getTime() >= next.getTime()) {
      next.setUTCDate(next.getUTCDate() + 1);
    }

    // Convertir de vuelta a UTC sumando 3h
    return next.getTime() + 3 * 3600 * 1000 - nowUtc;
  }

  private runBackup(): void {
    try {
      // El día a respaldar es el día ART que acaba de terminar
      const yesterday = new Date(
        Date.now() - 3 * 3600 * 1000 - 24 * 3600 * 1000,
      );
      const date = yesterday.toISOString().slice(0, 10);

      const dest = path.join(BACKUP_DIR, date);
      fs.mkdirSync(dest, { recursive: true });

      const copied: string[] = [];

      // history/YYYY-MM-DD.jsonl
      this.copyFile(
        path.join(DATA_DIR, 'history', `${date}.jsonl`),
        path.join(dest, `history-${date}.jsonl`),
        copied,
      );

      // live-operations/matrix/trades/YYYY-MM-DD.json
      this.copyFile(
        path.join(
          DATA_DIR,
          'live-operations',
          'matrix',
          'trades',
          `${date}.json`,
        ),
        path.join(dest, `matrix-trades-${date}.json`),
        copied,
      );

      // smart-grid/grids-YYYY-MM-DD.jsonl
      this.copyFile(
        path.join(DATA_DIR, 'smart-grid', `grids-${date}.jsonl`),
        path.join(dest, `grids-events-${date}.jsonl`),
        copied,
      );

      // snapshots de estado actual
      for (const [src, name] of [
        ['smart-grid/grids.json', 'grids-state.json'],
        ['smart-grid/pool.json', 'pool-state.json'],
        ['capital-state.json', 'capital-state.json'],
      ] as [string, string][]) {
        this.copyFile(path.join(DATA_DIR, src), path.join(dest, name), copied);
      }

      if (copied.length > 0) {
        this.logger.log(
          `Backup ${date}: ${copied.length} archivos → data/backups/${date}/`,
        );
      } else {
        this.logger.warn(`Backup ${date}: ningún archivo encontrado`);
      }
    } catch (e) {
      this.logger.error(`Error en backup: ${(e as Error).message}`);
    }
  }

  private copyFile(src: string, dest: string, copied: string[]): void {
    if (!fs.existsSync(src)) return;
    fs.copyFileSync(src, dest);
    copied.push(path.basename(src));
  }
}
