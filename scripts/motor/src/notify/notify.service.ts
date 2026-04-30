import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';

// Carga .env igual que executor — necesitamos las vars de Telegram
for (const file of [
  '../../../../build/.env',
  `../../../../build/.env.${process.env.BINANCE_ENV || 'production'}`,
]) {
  const p = path.resolve(__dirname, file);
  if (fs.existsSync(p)) {
    const lines = fs.readFileSync(p, 'utf-8').split('\n');
    for (const line of lines) {
      const [k, ...v] = line.split('=');
      if (k && v.length) process.env[k.trim()] ??= v.join('=').trim();
    }
  }
}

@Injectable()
export class NotifyService {
  private readonly logger = new Logger(NotifyService.name);
  private readonly token = process.env.TELEGRAM_BOT_TOKEN ?? '';
  private readonly chatId = process.env.TELEGRAM_CHAT_ID ?? '';

  get enabled(): boolean {
    return !!(this.token && this.chatId);
  }

  async send(text: string): Promise<void> {
    if (!this.enabled) {
      this.logger.debug(
        'Telegram no configurado — TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID ausentes',
      );
      return;
    }
    const body = JSON.stringify({
      chat_id: this.chatId,
      text,
      parse_mode: 'HTML',
    });
    return new Promise((resolve) => {
      const req = https.request(
        {
          hostname: 'api.telegram.org',
          path: `/bot${this.token}/sendMessage`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve());
        },
      );
      req.on('error', (e) => {
        this.logger.warn(`Telegram error: ${e.message}`);
        resolve();
      });
      req.write(body);
      req.end();
    });
  }

  async check(): Promise<boolean> {
    if (!this.enabled) return false;
    return new Promise((resolve) => {
      https
        .get(`https://api.telegram.org/bot${this.token}/getMe`, (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(data).ok === true);
            } catch {
              resolve(false);
            }
          });
        })
        .on('error', () => resolve(false));
    });
  }
}
