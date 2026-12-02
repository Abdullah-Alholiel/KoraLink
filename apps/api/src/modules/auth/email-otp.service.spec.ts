import { HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { EmailOtpService } from './email-otp.service';
import { ResendService } from './resend.service';
import { BrevoService, parseFromAddress } from './brevo.service';
import { EMAIL_SENDER_PROVIDER } from './email-sender.provider';

describe('EmailOtpService', () => {
  function setup(overrides: {
    otpStore?: Record<string, jest.Mock>;
    db?: Record<string, jest.Mock>;
    userRow?: Record<string, unknown> | undefined;
  } = {}) {
    const otpStore = {
      isCooldownActive: jest.fn().mockResolvedValue(false),
      // P2-194: the send gate reads remaining seconds; default = no cooldown.
      getCooldownRemaining: jest.fn().mockResolvedValue(0),
      getDailyCount: jest.fn().mockResolvedValue(0),
      getIpDailyCount: jest.fn().mockResolvedValue(0),
      incrementIpDaily: jest.fn().mockResolvedValue(1),
      setOtp: jest.fn().mockResolvedValue(undefined),
      setCooldown: jest.fn().mockResolvedValue(undefined),
      incrementDaily: jest.fn().mockResolvedValue(1),
      getOtp: jest.fn().mockResolvedValue('123456'),
      deleteOtp: jest.fn().mockResolvedValue(undefined),
      // Run-#53: mutex pass-through — the real OtpStoreService serializes the
      // fn per key; the mock just runs it inline.
      withVerifyLock: jest.fn((_key: string, fn: () => Promise<unknown>) => fn()),
      getFailCount: jest.fn().mockResolvedValue(0),
      incrementFail: jest.fn().mockResolvedValue(1),
      resetFails: jest.fn().mockResolvedValue(undefined),
      // P2-241: the lockout 429 reads the armed deadline (P2-198 parity);
      // default = none armed → retryAfter 0.
      getLockoutRemaining: jest.fn().mockResolvedValue(0),
      ...(overrides.otpStore ?? {}),
    };

    const existingUser = overrides.userRow;

    const db = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue(existingUser ? [existingUser] : []),
      insert: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue([
        {
          id: 'new-uuid',
          email: 'new@example.com',
          phone: null,
          role: 'Player',
          full_name: null,
          banned_at: null,
          suspended_until: null,
          deleted_at: null,
          email_verified_at: null,
        },
      ]),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      eq: jest.fn().mockResolvedValue(undefined),
      ...(overrides.db ?? {}),
    };

    const jwt = { signAsync: jest.fn().mockResolvedValue('jwt-token') };
    const config = { get: jest.fn().mockReturnValue('7d') };
    const emailSender = { send: jest.fn().mockResolvedValue(undefined) };

    const service = new EmailOtpService(
      db as never,
      jwt as never,
      config as never,
      otpStore as never,
      emailSender as never,
    );

    return { service, otpStore, db, jwt, emailSender };
  }

  const BASE_USER = {
    id: 'u-1',
    email: 'user@example.com',
    phone: null,
    role: 'Player',
    full_name: 'Existing',
    banned_at: null,
    suspended_until: null,
    deleted_at: null,
    email_verified_at: new Date('2026-01-01'),
  };

  it('sends OTP: stores code, starts cooldown + counters, dispatches email', async () => {
    const { service, otpStore, emailSender } = setup();
    await service.requestEmailOtp('User@Example.com', '1.2.3.4');
    expect(otpStore.setOtp).toHaveBeenCalledWith('email:User@Example.com', expect.any(String));
    expect(otpStore.setCooldown).toHaveBeenCalledWith('email:User@Example.com');
    expect(otpStore.incrementDaily).toHaveBeenCalledWith('email:User@Example.com');
    expect(otpStore.incrementIpDaily).toHaveBeenCalledWith('1.2.3.4');
    expect(emailSender.send).toHaveBeenCalledWith(
      'User@Example.com',
      expect.any(String),
      expect.stringContaining('KoraLink'),
      expect.any(String),
    );
  });

  it('send blocked by cooldown (429)', async () => {
    const { service, emailSender } = setup({
      otpStore: {
        // P2-194: the gate reads getCooldownRemaining (single cache read).
        getCooldownRemaining: jest.fn().mockResolvedValue(41),
      },
    });
    const err = await service.requestEmailOtp('a@b.com').catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getResponse()).toMatchObject({
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      retryAfter: 41,
    });
    expect(emailSender.send).not.toHaveBeenCalled();
  });

  it('send blocked by daily cap (429)', async () => {
    const { service, emailSender } = setup({
      otpStore: { getDailyCount: jest.fn().mockResolvedValue(10) },
    });
    await expect(service.requestEmailOtp('a@b.com')).rejects.toBeInstanceOf(HttpException);
    expect(emailSender.send).not.toHaveBeenCalled();
  });

  it('send blocked by per-IP daily cap (429)', async () => {
    const { service, emailSender } = setup({
      otpStore: { getIpDailyCount: jest.fn().mockResolvedValue(50) },
    });
    await expect(service.requestEmailOtp('a@b.com', '1.2.3.4')).rejects.toBeInstanceOf(
      HttpException,
    );
    expect(emailSender.send).not.toHaveBeenCalled();
  });

  it('send for soft-deleted account → SILENT drop (202 contract): no email, no code stored', async () => {
    const { service, emailSender, otpStore } = setup({
      userRow: { ...BASE_USER, deleted_at: new Date() },
    });
    // Anti-enumeration: the response is indistinguishable from a send to an
    // unknown address — resolves normally, no 403, nothing dispatched.
    await expect(service.requestEmailOtp('user@example.com')).resolves.toBeUndefined();
    expect(emailSender.send).not.toHaveBeenCalled();
    expect(otpStore.setOtp).not.toHaveBeenCalled();
  });

  it('verify: happy path (existing user) → token + isNewUser=false', async () => {
    const { service, otpStore, jwt } = setup({ userRow: { ...BASE_USER } });
    const out = await service.verifyEmailOtp('user@example.com', '123456', 'player');
    expect(out).toEqual({ token: 'jwt-token', isNewUser: false });
    expect(otpStore.deleteOtp).toHaveBeenCalledWith('email:user@example.com');
    expect(jwt.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'u-1', email: 'user@example.com', role: 'Player' }),
      expect.anything(),
    );
  });

  it('verify: unknown email → creates account, isNewUser=true', async () => {
    const { service, db, jwt } = setup({ userRow: undefined });
    const out = await service.verifyEmailOtp('new@example.com', '123456', 'player');
    expect(db.insert).toHaveBeenCalled();
    expect(out.isNewUser).toBe(true);
    expect(jwt.signAsync).toHaveBeenCalledWith(
      expect.not.objectContaining({ phone: expect.anything() }),
      expect.anything(),
    );
  });

  it('verify: lost create race (23505) → joins winner row, login still completes', async () => {
    // Two concurrent verifies share one fresh code: both pass getOtp before
    // either deleteOtp lands; the loser's INSERT hits the lower(email) unique
    // index. The loser must re-select the winner and finish the login — not 500.
    const raceErr = Object.assign(new Error('unique_violation'), { code: '23505' });
    const winnerRow = {
      ...BASE_USER,
      id: 'winner-uuid',
      email: 'new@example.com',
      full_name: null,
      email_verified_at: null,
    };
    let selects = 0;
    const { service, jwt } = setup({
      userRow: undefined,
      db: {
        select: jest.fn(() => ({
          from: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          limit: jest.fn(() =>
            ++selects === 1 ? Promise.resolve([]) : Promise.resolve([winnerRow]),
          ),
        })),
        insert: jest.fn().mockReturnThis(),
        values: jest.fn().mockReturnValue({
          returning: jest.fn().mockRejectedValue(raceErr),
        }),
      },
    });
    const out = await service.verifyEmailOtp('new@example.com', '123456', 'player');
    expect(out).toEqual({ token: 'jwt-token', isNewUser: true });
    expect(selects).toBe(2);
    expect(jwt.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'winner-uuid' }),
      expect.anything(),
    );
  });

  it('verify: non-23505 insert failure still surfaces (no swallow)', async () => {
    const boom = Object.assign(new Error('connection terminated'), { code: '08006' });
    const { service } = setup({
      userRow: undefined,
      db: {
        select: jest.fn(() => ({
          from: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          limit: jest.fn().mockResolvedValue([]),
        })),
        insert: jest.fn().mockReturnThis(),
        values: jest.fn().mockReturnValue({
          returning: jest.fn().mockRejectedValue(boom),
        }),
      },
    });
    await expect(service.verifyEmailOtp('new@example.com', '123456', 'player')).rejects.toThrow(
      'connection terminated',
    );
  });

  it('verify: wrong code → fail counter incremented + 401', async () => {
    const { service, otpStore } = setup({
      otpStore: { getOtp: jest.fn().mockResolvedValue('999999') },
    });
    await expect(service.verifyEmailOtp('user@example.com', '123456')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(otpStore.incrementFail).toHaveBeenCalledWith('email:user@example.com');
  });

  it('verify: locked out after 5 fails (429)', async () => {
    const { service } = setup({
      otpStore: { getFailCount: jest.fn().mockResolvedValue(5) },
    });
    await expect(service.verifyEmailOtp('user@example.com', '123456')).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });

  it('verify: banned account → 403', async () => {
    const { service } = setup({ userRow: { ...BASE_USER, banned_at: new Date() } });
    await expect(service.verifyEmailOtp('user@example.com', '123456')).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
    });
  });

  it('verify: surface separation — Player token rejected for ops', async () => {
    const { service } = setup({ userRow: { ...BASE_USER } });
    await expect(
      service.verifyEmailOtp('user@example.com', '123456', 'ops'),
    ).rejects.toBeInstanceOf(HttpException);
  });

  // ── t_5b44559a (admin prod login): the ops role gate must carry a STABLE
  // machine code so the console renders specific "no admin access" copy —
  // the brief's done-when item 3. Message text unchanged (EN contract).
  it('verify: ops surface gate rejects a Player with 403 OPS_ROLE_REQUIRED', async () => {
    const { service } = setup({ userRow: { ...BASE_USER } });
    const err = await service
      .verifyEmailOtp('user@example.com', '123456', 'ops')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect((err as HttpException).getResponse()).toMatchObject({
      message: 'This console is for admins and venue owners only. Players use the KoraLink app.',
      code: 'OPS_ROLE_REQUIRED',
    });
  });

  it('verify: ops surface admits Admin and VenueOwner roles (no gate throw)', async () => {
    for (const role of ['Admin', 'VenueOwner']) {
      const { service } = setup({ userRow: { ...BASE_USER, role } });
      // Passes the gate; downstream mint may fail on spec stubs, but the 403
      // OPS_ROLE_REQUIRED must NOT be the failure mode.
      const err = await service
        .verifyEmailOtp('user@example.com', '123456', 'ops')
        .catch((e: unknown) => e);
      const response = (err as HttpException).getResponse?.() as
        | { code?: string }
        | string
        | undefined;
      const code = typeof response === 'string' ? undefined : response?.code;
      expect(code).not.toBe('OPS_ROLE_REQUIRED');
    }
  });

  // ── P2-241 (Reviewer A run #153): the email verify lockout 429 carries the
  // machine-readable retryAfter countdown — exact parity with the phone flow
  // (auth.service.ts P2-198). A missing/legacy deadline degrades to 0.

  it('verify: lockout 429 carries retryAfter from the armed deadline (P2-241 / P2-198 parity)', async () => {
    const { service } = setup({
      otpStore: {
        getFailCount: jest.fn().mockResolvedValue(5),
        getLockoutRemaining: jest.fn().mockResolvedValue(734),
      },
    });
    const err = await service
      .verifyEmailOtp('user@example.com', '123456')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect((err as HttpException).getResponse()).toMatchObject({
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      message: 'Too many attempts. Try again later.',
      retryAfter: 734,
    });
  });

  it('verify: lockout 429 degrades to retryAfter 0 without an armed deadline (legacy entries)', async () => {
    const { service } = setup({
      otpStore: {
        getFailCount: jest.fn().mockResolvedValue(5),
        getLockoutRemaining: jest.fn().mockResolvedValue(0),
      },
    });
    const err = await service
      .verifyEmailOtp('user@example.com', '123456')
      .catch((e: unknown) => e);
    expect((err as HttpException).getResponse()).toMatchObject({ retryAfter: 0 });
  });
});

describe('ResendService', () => {
  function make(configGet: (k: string) => string | undefined) {
    const config = { get: configGet };
    return new ResendService(config as never);
  }

  it('logs instead of sending when RESEND_API_KEY is empty', async () => {
    const svc = make(() => undefined);
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy as never;
    await svc.send('a@b.com', 's', '<p>x</p>');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('posts to Resend API when key present', async () => {
    const svc = make((k) => (k === 'RESEND_API_KEY' ? 're_key' : undefined));
    const fetchSpy = jest.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchSpy as never;
    await svc.send('a@b.com', 's', '<p>x</p>');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.resend.com/emails',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer re_key' }),
      }),
    );
  });

  it('throws 503 when provider rejects', async () => {
    const svc = make((k) => (k === 'RESEND_API_KEY' ? 're_key' : undefined));
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 422, text: async () => 'err' });
    await expect(svc.send('a@b.com', 's', '<p>x</p>')).rejects.toBeInstanceOf(HttpException);
  });
});

describe('BrevoService', () => {
  function make(configGet: (k: string) => string | undefined) {
    const config = { get: configGet };
    return new BrevoService(config as never);
  }

  it('logs instead of sending when BREVO_API_KEY is empty', async () => {
    const svc = make(() => undefined);
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy as never;
    await svc.send('a@b.com', 's', '<p>x</p>', '123456');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('503s when key present but BREVO_FROM missing (no shared fallback sender)', async () => {
    const svc = make((k) => (k === 'BREVO_API_KEY' ? 'brevo_key' : undefined));
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy as never;
    await expect(svc.send('a@b.com', 's', '<p>x</p>')).rejects.toBeInstanceOf(HttpException);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('posts to Brevo API with parsed sender when key + from present', async () => {
    const svc = make((k) =>
      k === 'BREVO_API_KEY' ? 'brevo_key' : k === 'BREVO_FROM' ? 'KoraLink <no-reply@koralink.sa>' : undefined,
    );
    const fetchSpy = jest.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchSpy as never;
    await svc.send('a@b.com', 's', '<p>x</p>', '123456');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.brevo.com/v3/smtp/email',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'api-key': 'brevo_key' }),
      }),
    );
    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body).toEqual({
      sender: { name: 'KoraLink', email: 'no-reply@koralink.sa' },
      to: [{ email: 'a@b.com' }],
      subject: 's',
      htmlContent: '<p>x</p>',
    });
  });

  it('throws 503 when provider rejects', async () => {
    const svc = make((k) =>
      k === 'BREVO_API_KEY' ? 'brevo_key' : k === 'BREVO_FROM' ? 'KoraLink <no-reply@koralink.sa>' : undefined,
    );
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401, text: async () => 'err' });
    await expect(svc.send('a@b.com', 's', '<p>x</p>')).rejects.toBeInstanceOf(HttpException);
  });
});

describe('parseFromAddress', () => {
  it('parses "Name <addr>" form and strips quotes', () => {
    expect(parseFromAddress('KoraLink <no-reply@koralink.sa>')).toEqual({
      name: 'KoraLink',
      email: 'no-reply@koralink.sa',
    });
    expect(parseFromAddress('"KoraLink App" <no-reply@koralink.sa>')).toEqual({
      name: 'KoraLink App',
      email: 'no-reply@koralink.sa',
    });
  });

  it('falls back to a default display name for bare addresses', () => {
    expect(parseFromAddress('no-reply@koralink.sa')).toEqual({
      name: 'KoraLink',
      email: 'no-reply@koralink.sa',
    });
  });
});

describe('EMAIL_SENDER_PROVIDER factory', () => {
  const makeConfig = (env: Record<string, string | undefined>) =>
    ({ get: (k: string) => env[k] }) as never;

  it('defaults to ResendService when EMAIL_PROVIDER is unset', () => {
    const sender = EMAIL_SENDER_PROVIDER.useFactory(makeConfig({}));
    expect(sender).toBeInstanceOf(ResendService);
  });

  it('selects ResendService for EMAIL_PROVIDER=resend', () => {
    const sender = EMAIL_SENDER_PROVIDER.useFactory(
      makeConfig({ EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_key' }),
    );
    expect(sender).toBeInstanceOf(ResendService);
  });

  it('selects BrevoService for EMAIL_PROVIDER=brevo (any case/whitespace)', () => {
    const sender = EMAIL_SENDER_PROVIDER.useFactory(
      makeConfig({ EMAIL_PROVIDER: ' Brevo ', BREVO_API_KEY: 'b_key', BREVO_FROM: 'K <n@k.sa>' }),
    );
    expect(sender).toBeInstanceOf(BrevoService);
  });
});
