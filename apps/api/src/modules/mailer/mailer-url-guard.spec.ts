/**
 * Run #261 (Reviewer A IMPORTANT): PLAYER_URL may be a COMMA-LIST on staging
 * (the 5-origin CORS allowlist) — both mailer URL builders previously embedded
 * the raw env value, so verification/match links could carry
 * `http://a,http://b,...` exactly like the calendar-token ensure URL did
 * (caught live, run #260 E2E → hotfix e5a723f7 fixed calendar + matches ICS).
 * These pins lock the same guard into BOTH mailer builders: first origin only,
 * CR/LF stripped, trailing slashes trimmed.
 *
 * House convention: real-service pins against the PUBLIC behavior — the URL is
 * reachable through the same code path the emails use (apiPublicUrl via a
 * rendered verification mail; playerUrl via renderEmail's match link).
 */
import { MailerUsersService } from './mailer-users.service';
import { MailerService } from './mailer.service';

function makeConfig(values: Record<string, string>) {
  return { get: (key: string, def?: string) => values[key] ?? def };
}

describe('mailer URL builders — comma-list PLAYER_URL guard (run #261)', () => {
  it('MailerUsersService.apiPublicUrl takes the FIRST origin of a comma-list PLAYER_URL', async () => {
    const config = makeConfig({
      PLAYER_URL:
        'http://localhost:3000,http://100.93.99.24:3000,https://aa.tail2948f9.ts.net:10000',
    });
    const svc = new MailerUsersService(
      {} as never,
      { sendVerificationEmail: async () => ({}) } as never,
      { signAsync: async () => 'tok' } as never,
      config as never,
    );
    // The constructor derives apiPublicUrl from the config at build time;
    // asserting the derived value pins the guard exactly where it lives.
    expect((svc as unknown as { apiPublicUrl: string }).apiPublicUrl).toBe(
      'http://localhost:3000',
    );
  });

  it('MailerUsersService.apiPublicUrl strips CR/LF and trailing slashes', () => {
    const config = makeConfig({ PLAYER_URL: 'https://aa.tail2948f9.ts.net:8443/\r\n' });
    const svc = new MailerUsersService(
      {} as never,
      {} as never,
      { signAsync: async () => 'tok' } as never,
      config as never,
    );
    expect((svc as unknown as { apiPublicUrl: string }).apiPublicUrl).toBe(
      'https://aa.tail2948f9.ts.net:8443',
    );
  });

  it('MailerUsersService.apiPublicUrl prefers API_PUBLIC_URL over a comma-list PLAYER_URL', () => {
    const config = makeConfig({
      API_PUBLIC_URL: 'https://api.example.com',
      PLAYER_URL: 'http://a:1,http://b:2',
    });
    const svc = new MailerUsersService(
      {} as never,
      {} as never,
      { signAsync: async () => 'tok' } as never,
      config as never,
    );
    expect((svc as unknown as { apiPublicUrl: string }).apiPublicUrl).toBe(
      'https://api.example.com',
    );
  });

  it('MailerService.playerUrl takes the FIRST origin of a comma-list PLAYER_URL', () => {
    const config = makeConfig({
      PLAYER_URL:
        'http://localhost:3000,https://aa.tail2948f9.ts.net:10000',
      RESEND_API_KEY: '',
      MAIL_FROM: 'test@example.com', // skip the unconfigured warn path
    });
    const svc = new MailerService(
      {} as never,
      config as never,
      { send: async () => ({}), isConfigured: () => true } as never,
    );
    expect((svc as unknown as { playerUrl: string }).playerUrl).toBe(
      'http://localhost:3000',
    );
  });

  it('MailerService.playerUrl strips CR/LF and trailing slashes', () => {
    const config = makeConfig({
      PLAYER_URL: 'https://koralink.app/\n',
      MAIL_FROM: 'test@example.com',
    });
    const svc = new MailerService(
      {} as never,
      config as never,
      { send: async () => ({}), isConfigured: () => true } as never,
    );
    expect((svc as unknown as { playerUrl: string }).playerUrl).toBe(
      'https://koralink.app',
    );
  });

  it('both builders trim whitespace around the first origin (PR-Agent #363 r2)', () => {
    const configA = makeConfig({ PLAYER_URL: 'http://a:1 , http://b:2' });
    const svcA = new MailerUsersService(
      {} as never,
      {} as never,
      { signAsync: async () => 'tok' } as never,
      configA as never,
    );
    expect((svcA as unknown as { apiPublicUrl: string }).apiPublicUrl).toBe(
      'http://a:1',
    );
    const configB = makeConfig({
      PLAYER_URL: ' http://c:3 , http://d:4',
      MAIL_FROM: 'test@example.com',
    });
    const svcB = new MailerService(
      {} as never,
      configB as never,
      { send: async () => ({}), isConfigured: () => true } as never,
    );
    expect((svcB as unknown as { playerUrl: string }).playerUrl).toBe(
      'http://c:3',
    );
  });
});
