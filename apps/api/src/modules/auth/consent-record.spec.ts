import { BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

/**
 * D-20261206-01 (run #257): signup consent record — the verify-otp contract.
 * The PWA passes the terms version displayed on the login accept line; the
 * service stamps terms_accepted_at + terms_version on success. Pins:
 *  - the DTO accepts termsVersion (bounded 20 chars) and passes it through;
 *  - absent termsVersion = NO consent write (never fabricate a legal record);
 *  - present termsVersion writes BOTH columns via withTimestamp;
 *  - the email path mirrors the contract (same DTO shape).
 */

function makeDb() {
  const set = jest.fn((arg: Record<string, unknown>) => ({
    where: () => ({ returning: () => Promise.resolve([{ id: 'u-1' }]) }),
    captured: arg,
  }));
  let captured: Record<string, unknown> | undefined;
  const svc = {
    db: {
      update: () => ({
        set: (arg: Record<string, unknown>) => {
          captured = arg;
          return { where: () => Promise.resolve() };
        },
      }),
    } as never,
    getCaptured: () => captured,
  };
  return svc;
}

describe('D-20261206-01: consent record (run #257)', () => {
  it('VerifyOtpDto accepts a bounded termsVersion', async () => {
    const dto = plainToInstance(VerifyOtpDto, {
      phone: '+966500000001',
      code: '123456',
      surface: 'player',
      termsVersion: '2026-12',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
    expect(dto.termsVersion).toBe('2026-12');
  });

  it('VerifyOtpDto rejects termsVersion > 20 chars', async () => {
    const dto = plainToInstance(VerifyOtpDto, {
      phone: '+966500000001',
      code: '123456',
      termsVersion: 'x'.repeat(21),
    });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'termsVersion')).toBe(true);
  });

  it('verifyOtp stamps BOTH consent columns through the REAL service (mock db)', async () => {
    // PR-Agent r1 (PR #354): the old pin called its own local stamp function —
    // vacuous. This one drives AuthService.verifyOtp with a mock OtpStore/JWT
    // and asserts the consent UPDATE actually runs with the right columns.
    const setCalls: Array<Record<string, unknown>> = [];
    const updateWhere = jest.fn().mockResolvedValue(undefined);
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: () => Promise.resolve([{ id: 'u-1', phone: '+966500000001', role: 'Player', banned_at: null, suspended_until: null, deleted_at: null, full_name: 'Existing' }]) }),
        }),
      }),
      update: () => ({
        set: (arg: Record<string, unknown>) => {
          setCalls.push(arg);
          return { where: updateWhere };
        },
      }),
    } as never;
    const svc = new AuthService(
      db,
      { sign: jest.fn().mockReturnValue('jwt') } as never,
      { get: jest.fn().mockReturnValue('7d') } as never,
      {} as never,
      {
        withVerifyLock: (_key: string, cb: () => Promise<void>) => cb(),
        getFailCount: jest.fn().mockResolvedValue(0),
        getOtp: jest.fn().mockResolvedValue('123456'),
        deleteOtp: jest.fn().mockResolvedValue(undefined),
        resetFails: jest.fn().mockResolvedValue(undefined),
      } as never,
    );

    const out = await svc.verifyOtp('+966500000001', '123456', 'player', '2026-12');

    expect(out.isNewUser).toBe(false);
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0].terms_accepted_at).toBeInstanceOf(Date);
    expect(setCalls[0].terms_version).toBe('2026-12');
    expect(updateWhere).toHaveBeenCalledTimes(1);
  });

  it('verifyOtp with NO termsVersion performs NO consent write (real service)', async () => {
    const setCalls: Array<Record<string, unknown>> = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: () => Promise.resolve([{ id: 'u-1', phone: '+966500000001', role: 'Player', banned_at: null, suspended_until: null, deleted_at: null, full_name: 'Existing' }]) }),
        }),
      }),
      update: () => ({
        set: (arg: Record<string, unknown>) => {
          setCalls.push(arg);
          return { where: () => Promise.resolve() };
        },
      }),
    } as never;
    const svc = new AuthService(
      db,
      { sign: jest.fn().mockReturnValue('jwt') } as never,
      { get: jest.fn().mockReturnValue('7d') } as never,
      {} as never,
      {
        withVerifyLock: (_key: string, cb: () => Promise<void>) => cb(),
        getFailCount: jest.fn().mockResolvedValue(0),
        getOtp: jest.fn().mockResolvedValue('123456'),
        deleteOtp: jest.fn().mockResolvedValue(undefined),
        resetFails: jest.fn().mockResolvedValue(undefined),
      } as never,
    );

    await svc.verifyOtp('+966500000001', '123456', 'player');
    expect(setCalls).toHaveLength(0);
  });

  it('whitespace-only termsVersion never stamps (trim guard, real service)', async () => {
    const setCalls: Array<Record<string, unknown>> = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: () => Promise.resolve([{ id: 'u-1', phone: '+966500000001', role: 'Player', banned_at: null, suspended_until: null, deleted_at: null, full_name: 'Existing' }]) }),
        }),
      }),
      update: () => ({
        set: (arg: Record<string, unknown>) => {
          setCalls.push(arg);
          return { where: () => Promise.resolve() };
        },
      }),
    } as never;
    const svc = new AuthService(
      db,
      { sign: jest.fn().mockReturnValue('jwt') } as never,
      { get: jest.fn().mockReturnValue('7d') } as never,
      {} as never,
      {
        withVerifyLock: (_key: string, cb: () => Promise<void>) => cb(),
        getFailCount: jest.fn().mockResolvedValue(0),
        getOtp: jest.fn().mockResolvedValue('123456'),
        deleteOtp: jest.fn().mockResolvedValue(undefined),
        resetFails: jest.fn().mockResolvedValue(undefined),
      } as never,
    );

    await svc.verifyOtp('+966500000001', '123456', 'player', '   ');
    expect(setCalls).toHaveLength(0);
  });

  it('DTO rejects whitespace-only termsVersion (pattern)', async () => {
    const dto = plainToInstance(VerifyOtpDto, {
      phone: '+966500000001',
      code: '123456',
      termsVersion: '   ',
    });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'termsVersion')).toBe(true);
  });

  it('migration 0063 exists with both columns (journal tripwire covers the chain)', () => {
    const sql = require('fs').readFileSync(
      require('path').join(__dirname, '../../../drizzle/0063_signup_consent_record.sql'),
      'utf8',
    );
    expect(sql).toContain('"terms_accepted_at"');
    expect(sql).toContain('"terms_version"');
  });
});
