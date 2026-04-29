import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { SessionConfig } from '../types';

const CONFIG_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/session_config.json',
);

const DEFAULT_CONFIG: SessionConfig = {
  date: new Date().toISOString().slice(0, 10),
  symbol: 'SOLUSDT',
  direction_bias: 'BOTH',
  capital_per_trade: 100,
  leverage: 7,
  max_trades_day: 3,
  short_min_score: 8,
  long_min_score: 10,
  veto_hours_utc: [18, 19, 20, 21, 22, 23, 0],
  notes: 'Sin configuración de sesión cargada',
  auto_fetch: [
    'btc_funding',
    'sol_funding',
    'sol_oi_delta_1h',
    'btc_dominance',
  ],
};

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);
  private config: SessionConfig = DEFAULT_CONFIG;

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (fs.existsSync(CONFIG_PATH)) {
        const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
        this.config = { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
        this.logger.log(
          `Session config cargada: ${this.config.symbol} — ${this.config.direction_bias}`,
        );
      } else {
        this.logger.warn(
          'session_config.json no encontrado — usando config por defecto',
        );
      }
    } catch (e) {
      this.logger.error(`Error cargando session_config: ${e}`);
    }
  }

  getConfig(): SessionConfig {
    return this.config;
  }

  setConfig(config: Partial<SessionConfig>): SessionConfig {
    this.config = {
      ...this.config,
      ...config,
      date: new Date().toISOString().slice(0, 10),
    };
    try {
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(this.config, null, 2));
      this.logger.log(
        `Session config actualizada: ${this.config.symbol} — ${this.config.notes}`,
      );
    } catch (e) {
      this.logger.error(`Error guardando session_config: ${e}`);
    }
    return this.config;
  }

  isVetoHour(): boolean {
    const hourUtc = new Date().getUTCHours();
    return this.config.veto_hours_utc.includes(hourUtc);
  }
}
