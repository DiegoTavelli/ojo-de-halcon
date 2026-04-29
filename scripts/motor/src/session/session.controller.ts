import { Body, Controller, Get, Post } from '@nestjs/common';
import { SessionService } from './session.service';
import { SessionConfig } from '../types';

@Controller('session')
export class SessionController {
  constructor(private readonly session: SessionService) {}

  @Get()
  getConfig() {
    return this.session.getConfig();
  }

  @Post()
  setConfig(@Body() body: Partial<SessionConfig>) {
    return this.session.setConfig(body);
  }
}
