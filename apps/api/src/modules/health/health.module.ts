import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { CaptchaModule } from '../../common/captcha/captcha.module';
// t_73b5b0dd: the health payload now carries the phone-channel availability
// signal (sms.enabled), composed from UnifonicService.isConfigured() — the
// SAME decision the send path makes. AuthModule already exports the service
// (P1-19, run #44), so this import wires the provider without duplicating it.
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [CaptchaModule, AuthModule],
  controllers: [HealthController],
})
export class HealthModule {}
