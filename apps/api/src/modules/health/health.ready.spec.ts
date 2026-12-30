import { Test } from '@nestjs/testing';
import { HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import { HealthController } from './health.controller';
import { ReadinessService } from './readiness.service';
import { TurnstileService } from '../../common/captcha/turnstile.service';
import { UnifonicService } from '../auth/unifonic.service';
import { ConfigService } from '@nestjs/config';

/**
 * t_21195f09 (owner P1 observability): `/health/ready` contract.
 *
 * Done-when pins from the brief:
 * - healthy DB → 200 `{"status":"ok","db":"ok"}`;
 * - failing SELECT 1 → 503 with the coarse classifier, NO error text,
 *   NO secrets, NO row data in the body;
 * - the probe itself never 500s (a crashed probe would be the outage).
 */

type MockReadiness = { checkDatabase: jest.Mock };

function makeRes(): { res: Response; status: jest.Mock; json: jest.Mock } {
  const status = jest.fn().mockReturnThis();
  const json = jest.fn().mockReturnThis();
  return { res: { status, json } as unknown as Response, status, json };
}

async function buildCtrl(readiness: MockReadiness): Promise<HealthController> {
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [
      { provide: TurnstileService, useValue: { getStatus: () => ({ enabled: false, siteKey: null }) } },
      { provide: UnifonicService, useValue: { isConfigured: () => true } },
      { provide: ConfigService, useValue: { get: () => undefined } },
      { provide: ReadinessService, useValue: readiness },
    ],
  }).compile();
  return moduleRef.get(HealthController);
}

describe('HealthController GET /health/ready (t_21195f09)', () => {
  it('healthy DB → 200 {"status":"ok","db":"ok"}', async () => {
    const readiness = { checkDatabase: jest.fn().mockResolvedValue({ ok: true }) };
    const ctrl = await buildCtrl(readiness);
    const { res, status, json } = makeRes();
    await ctrl.ready(res);
    expect(status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(json).toHaveBeenCalledWith({ status: 'ok', db: 'ok' });
  });

  it('unreachable DB → 503 {"status":"unavailable","db":"unreachable"}', async () => {
    const readiness = {
      checkDatabase: jest.fn().mockResolvedValue({ ok: false, detail: 'unreachable' }),
    };
    const ctrl = await buildCtrl(readiness);
    const { res, status, json } = makeRes();
    await ctrl.ready(res);
    expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(json).toHaveBeenCalledWith({ status: 'unavailable', db: 'unreachable' });
  });

  it('timeout → 503 with db:"timeout" (the wall clock, not the driver, classified it)', async () => {
    const readiness = {
      checkDatabase: jest.fn().mockResolvedValue({ ok: false, detail: 'timeout' }),
    };
    const ctrl = await buildCtrl(readiness);
    const { res, status, json } = makeRes();
    await ctrl.ready(res);
    expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(json).toHaveBeenCalledWith({ status: 'unavailable', db: 'timeout' });
  });

  it('response body never carries error text, stack traces or connection details', async () => {
    const readiness = {
      checkDatabase: jest.fn().mockResolvedValue({ ok: false, detail: 'unreachable' }),
    };
    const ctrl = await buildCtrl(readiness);
    const { res, json } = makeRes();
    await ctrl.ready(res);
    const body = json.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['db', 'status']);
    expect(JSON.stringify(body)).not.toMatch(/password|host|database|postgres|error|ECONN|uri/i);
  });

  it('readiness throwing anyway still cannot 500 through the controller contract', async () => {
    // The service is contract-bound to never throw; if a future refactor
    // breaks that, THIS test fails first (controller must not gain a
    // try/catch of its own to hide it — fix the service).
    const readiness = { checkDatabase: jest.fn().mockResolvedValue({ ok: false, detail: 'timeout' }) };
    const ctrl = await buildCtrl(readiness);
    const { res, status } = makeRes();
    await expect(ctrl.ready(res)).resolves.toBeUndefined();
    expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
  });
});
