import { Injectable, Logger } from '@nestjs/common';

/**
 * Centraliza todos los ALERT: del motor.
 * Un solo proceso PM2 ("motor") emite todas las alertas → un solo Monitor Claude.
 */
@Injectable()
export class AlertService {
  private readonly logger = new Logger(AlertService.name);

  emit(type: string, payload: Record<string, unknown> = {}): void {
    const payloadStr = Object.entries(payload)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    const line = `ALERT:${type}${payloadStr ? ' ' + payloadStr : ''}`;
    process.stdout.write(line + '\n');
    this.logger.log(line);
  }
}
