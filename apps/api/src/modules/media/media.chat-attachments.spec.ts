import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  MAX_CHAT_BYTES,
  StorageNotConfiguredError,
  StorageUploadRejectedError,
  StorageService,
} from '../../common/storage/storage.service';
import { MediaService } from './media.service';
import { CreateMatchMessageDto } from '../matches/dto/create-match-message.dto';
import { MatchesService } from '../matches/matches.service';

/**
 * P1-3 media leg (run #275) — match-chat photo attachments:
 * - StorageService: managed-path shape pins + prefix isolation + put contract
 *   (mirrors media.dispute-attachments.spec.ts, run #244).
 * - MediaService: member-scoped upload + serve authz (roster membership ONLY —
 *   no admin exemption in the lobby).
 * - CreateMatchMessageDto + MatchesService.sendMessage: the send contract
 *   (managed path only, photo-only allowed, both-empty rejected).
 */

const MATCH = 'aaaaaaa1-1111-4111-8111-111111111111';
const OTHER_MATCH = 'ccccccc3-3333-4333-8333-333333333333';
const USER = 'bbbbbbb2-2222-4222-8222-222222222222';
const SHA = 'a'.repeat(64);
const GOOD = `/media/chat/${MATCH}/${SHA}.jpg`;

function makeStorage(configured?: boolean): StorageService {
  const isConfigured = configured !== false;
  const env: Record<string, string> = isConfigured
    ? {
        S3_ENDPOINT: 'http://127.0.0.1:8333',
        S3_BUCKET_VENUES: 'koralink-venues',
        S3_BUCKET_AVATARS: 'koralink-avatars',
        S3_ACCESS_KEY: 'ak',
        S3_SECRET_KEY: 'sk',
      }
    : {};
  return new StorageService({ get: (k: string) => env[k] } as never);
}

// ── StorageService: managed chat paths (run #244 pattern) ──────────────────

describe('StorageService chat paths (run #275)', () => {
  const storage = makeStorage();

  it('accepts the canonical managed chat path', () => {
    expect(storage.isManagedChatPath(GOOD)).toBe(true);
    expect(storage.isManagedChatPath(`/media/chat/${MATCH}/${SHA}.png`)).toBe(true);
    expect(storage.isManagedChatPath(`/media/chat/${MATCH}/${SHA}.webp`)).toBe(true);
  });

  it.each([
    ['venue photo', `/media/venues/v1/${SHA}.jpg`],
    ['avatar', `/media/avatars/u1/${SHA}.jpg`],
    ['dispute evidence', `/media/disputes/${MATCH}/${SHA}.jpg`],
    ['traversal', `/media/chat/${MATCH}/../venues/${SHA}.jpg`],
    ['traversal into venues', `/media/chat/../venues/${MATCH}/${SHA}.jpg`],
    ['external url', `https://evil.example/media/chat/${MATCH}/${SHA}.jpg`],
    ['non-uuid match', `/media/chat/not-a-uuid/${SHA}.jpg`],
    ['nested dir', `/media/chat/${MATCH}/x/${SHA}.jpg`],
    ['bad extension', `/media/chat/${MATCH}/${SHA}.svg`],
    ['no extension', `/media/chat/${MATCH}/${SHA}`],
    ['short hash', `/media/chat/${MATCH}/abc123.jpg`],
    ['missing prefix', `chat/${MATCH}/${SHA}.jpg`],
  ])('rejects %s', (_label, path) => {
    expect(storage.isManagedChatPath(path)).toBe(false);
  });

  it('resolves /media/chat/* to the venues bucket under the chat/ key prefix', () => {
    expect(storage.resolveManagedObject(GOOD)).toEqual({
      bucket: 'koralink-venues',
      key: `chat/${MATCH}/${SHA}.jpg`,
      surface: 'chat',
    });
  });

  it('keeps prefixes isolated: venue/avatar/dispute paths never resolve to the chat surface', () => {
    expect(storage.resolveManagedObject(`/media/venues/v1/${SHA}.jpg`)?.surface).toBe('venues');
    expect(storage.resolveManagedObject(`/media/avatars/u1/${SHA}.jpg`)?.surface).toBe('avatars');
    expect(storage.resolveManagedObject(`/media/disputes/${MATCH}/${SHA}.jpg`)?.surface).toBe(
      'disputes',
    );
    expect(storage.resolveManagedObject('/media/other/x.jpg')).toBeNull();
  });

  it('getChatImage / deleteChatImage refuse non-chat prefixes without any storage call', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch' as never);
    await expect(storage.getChatImage(`/media/venues/v1/${SHA}.jpg`)).resolves.toBeNull();
    await expect(storage.getChatImage(`/media/disputes/${MATCH}/${SHA}.jpg`)).resolves.toBeNull();
    await storage.deleteChatImage(`/media/venues/v1/${SHA}.jpg`);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('putChatImage throws StorageNotConfiguredError when env is absent', async () => {
    const unconfigured = makeStorage(false);
    await expect(
      unconfigured.putChatImage(MATCH, Buffer.from('x'), 'image/jpeg'),
    ).rejects.toBeInstanceOf(StorageNotConfiguredError);
  });

  // P2-485 (run #277): the input guards are TYPED rejections — bare Errors
  // here escaped the instanceof mapping as 500s on client-input conditions.
  it('putChatImage rejects an invalid matchId with typed bad-request-input (P2-485)', async () => {
    await expect(
      storage.putChatImage('not-a-uuid', Buffer.from('x'), 'image/jpeg'),
    ).rejects.toMatchObject({
      constructor: StorageUploadRejectedError,
      reason: 'bad-request-input',
    });
  });

  it('putChatImage rejects an empty body with typed bad-request-input (P2-485)', async () => {
    await expect(
      storage.putChatImage(MATCH, Buffer.alloc(0), 'image/jpeg'),
    ).rejects.toMatchObject({
      constructor: StorageUploadRejectedError,
      reason: 'bad-request-input',
    });
  });

  it('putChatImage enforces the 3 MB cap and magic-byte sniffing', async () => {
    const tooBig = Buffer.alloc(MAX_CHAT_BYTES + 1, 0xff);
    await expect(storage.putChatImage(MATCH, tooBig, 'image/jpeg')).rejects.toThrow(
      'file too large',
    );
    const notImage = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await expect(storage.putChatImage(MATCH, notImage, 'image/jpeg')).rejects.toThrow(
      'unsupported image type',
    );
    expect(MAX_CHAT_BYTES).toBe(3 * 1024 * 1024);
  });

  it('putChatImage stores content-addressed under chat/<matchId>/ in the venues bucket', async () => {
    const urls: string[] = [];
    const fetchSpy = jest
      .spyOn(global, 'fetch' as never)
      .mockImplementation((async (url: URL) => {
        urls.push(url.toString());
        return new Response('', { status: 200 });
      }) as never);
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3,
    ]);
    const stored = await storage.putChatImage(MATCH, png, undefined);
    expect(stored.path).toMatch(new RegExp(`^/media/chat/${MATCH}/[0-9a-f]{64}\\.png$`));
    expect(storage.isManagedChatPath(stored.path)).toBe(true);
    // Abuse-cost cap LISTs the prefix BEFORE the PUT (P2-428 pattern).
    expect(urls[0]).toContain('list-type=2');
    expect(urls.some((u) => u.includes(`/koralink-venues/chat/${MATCH}/`))).toBe(true);
    fetchSpy.mockRestore();
  });
});

// ── MediaService: member-scoped upload + serve ─────────────────────────────

describe('MediaService chat photos (run #275)', () => {
  function makeDb(member: boolean) {
    return {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => (member ? [{ id: 'mp1' }] : []),
          }),
        }),
      }),
    };
  }

  const storage = {
    putChatImage: jest.fn(),
    getChatImage: jest.fn(),
    isManagedChatPath: jest
      .fn()
      .mockImplementation((p: string) => p.startsWith('/media/chat/')),
  } as unknown as StorageService;

  const FILE = { buffer: Buffer.from('fakejpeg'), size: 100, mimetype: 'image/jpeg' };

  beforeEach(() => jest.clearAllMocks());

  it('upload: non-member → 403 (lobby rule; NO admin exemption exists here)', async () => {
    const svc = new MediaService(makeDb(false) as never, storage);
    await expect(svc.uploadChatImage(USER, MATCH, FILE)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(storage.putChatImage).not.toHaveBeenCalled();
  });

  it('upload: unconfigured storage → typed 503 (sentinel, not prose)', async () => {
    const svc = new MediaService(makeDb(true) as never, storage);
    (storage.putChatImage as jest.Mock).mockRejectedValue(
      // P2-485 (run #277): putChatImage reports its OWN surface ('chat').
      new StorageNotConfiguredError('chat'),
    );
    await expect(svc.uploadChatImage(USER, MATCH, FILE)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  // P2-485 (run #277): malformed matchId / empty body reach putChatImage as
  // typed bad-request-input rejections → 400 (was a bare Error → 500).
  it('upload: bad-request-input rejection → 400 (P2-485, was 500)', async () => {
    const svc = new MediaService(makeDb(true) as never, storage);
    (storage.putChatImage as jest.Mock).mockRejectedValue(
      new StorageUploadRejectedError('bad-request-input', 'invalid match id'),
    );
    await expect(svc.uploadChatImage(USER, MATCH, FILE)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('upload: cap exceeded → 409 with stable CHAT_UPLOAD_CAP code', async () => {
    const svc = new MediaService(makeDb(true) as never, storage);
    (storage.putChatImage as jest.Mock).mockRejectedValue(
      // P2-480: the typed rejection (reason 'surface-cap') — prose matching
      // is only the belt, never the primary path.
      new StorageUploadRejectedError('surface-cap', 'chat upload cap reached (100 objects)'),
    );
    await expect(svc.uploadChatImage(USER, MATCH, FILE)).rejects.toMatchObject({
      constructor: ConflictException,
      response: expect.objectContaining({ code: 'CHAT_UPLOAD_CAP' }),
    });
  });

  it('upload: substring-belt fallback still maps an UNTYPED cap error (P2-480 belt)', async () => {
    const svc = new MediaService(makeDb(true) as never, storage);
    (storage.putChatImage as jest.Mock).mockRejectedValue(
      new Error('chat upload cap reached (100 objects)'),
    );
    await expect(svc.uploadChatImage(USER, MATCH, FILE)).rejects.toMatchObject({
      constructor: ConflictException,
      response: expect.objectContaining({ code: 'CHAT_UPLOAD_CAP' }),
    });
  });

  it('upload: success returns the managed path', async () => {
    const svc = new MediaService(makeDb(true) as never, storage);
    (storage.putChatImage as jest.Mock).mockResolvedValue({
      path: GOOD,
      bytes: 100,
      mime: 'image/jpeg',
    });
    await expect(svc.uploadChatImage(USER, MATCH, FILE)).resolves.toEqual({
      path: GOOD,
      bytes: 100,
    });
  });

  it('serve: non-member (or unknown key) → uniform null → route 404s', async () => {
    const svc = new MediaService(makeDb(false) as never, storage);
    await expect(svc.serveChatImageForActor(USER, `${MATCH}/${SHA}.jpg`)).resolves.toBeNull();
    expect(storage.getChatImage).not.toHaveBeenCalled();
  });

  it('serve: member reads through (prefix-pinned)', async () => {
    const svc = new MediaService(makeDb(true) as never, storage);
    (storage.getChatImage as jest.Mock).mockResolvedValue({
      body: Buffer.from('x'),
      contentType: 'image/jpeg',
      length: 1,
    });
    await expect(svc.serveChatImageForActor(USER, `chat/${MATCH}/${SHA}.jpg`)).resolves.toEqual({
      body: expect.any(Buffer),
      contentType: 'image/jpeg',
    });
    expect(storage.getChatImage).toHaveBeenCalledWith(GOOD);
  });
});

// ── CreateMatchMessageDto: the managed-path pin ────────────────────────────

describe('CreateMatchMessageDto (run #275)', () => {
  async function validateBody(body: Record<string, unknown>) {
    const dto = plainToInstance(CreateMatchMessageDto, body);
    return validate(dto, { whitelist: true });
  }

  it('accepts a text+photo message with a managed path', async () => {
    const errors = await validateBody({
      content: 'look at this',
      clientMessageId: '9e2b6c1e-8f4a-4c3e-9b7d-2f5a1c0d9e8f',
      attachmentPath: GOOD,
    });
    expect(errors).toHaveLength(0);
  });

  it('accepts a PHOTO-ONLY message (content omitted)', async () => {
    const errors = await validateBody({ content: '', attachmentPath: GOOD });
    expect(errors).toHaveLength(0);
  });

  it.each([
    ['venue path', `/media/venues/v1/${SHA}.jpg`],
    ['dispute path', `/media/disputes/${MATCH}/${SHA}.jpg`],
    ['external url', `https://evil.example/media/chat/${MATCH}/${SHA}.jpg`],
    ['traversal', `/media/chat/${MATCH}/../venues/${SHA}.jpg`],
  ])('rejects %s as attachmentPath', async (_label, path) => {
    const errors = await validateBody({ content: 'x', attachmentPath: path });
    expect(errors.some((e) => e.property === 'attachmentPath')).toBe(true);
  });
});

// ── MatchesService.sendMessage: the send contract ──────────────────────────

describe('MatchesService.sendMessage attachment contract (run #275)', () => {
  function makeSendHarness(opts: {
    member?: boolean;
    existing?: Record<string, unknown> | null;
  }) {
    const insertedValues: Array<Record<string, unknown>> = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            // .for('update') on the match row AND .limit(1) on membership —
            // both hang off the same select().from().where() chain.
            for: async () => [
              {
                status: 'Open',
                scheduled_at: new Date(Date.now() + 60 * 60 * 1000),
                duration_mins: 90,
              },
            ],
            limit: async () => (opts.member === false ? [] : [{ id: 'mp1' }]),
          }),
        }),
      }),
      insert: () => ({
        values: (v: Record<string, unknown>) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              insertedValues.push(v);
              return [{ ...v, id: '55555555-5555-4555-8555-555555555555', created_at: new Date() }];
            },
          }),
        }),
      }),
    };
    const db = {
      query: {
        match_messages: {
          findFirst: async () => opts.existing ?? null,
        },
      },
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: USER, full_name: 'U', handle: 'u', avatar_url: null }],
          }),
        }),
      }),
      transaction: (fn: (t: unknown) => Promise<unknown>) => fn(tx),
    };
    return { db, insertedValues };
  }

  function makeSvc(db: unknown) {
    return new MatchesService(
      db as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { promoteNextInTx: async () => null } as never,
    );
  }

  it('photo-only message (no text) inserts with the attachment and empty content', async () => {
    const { db, insertedValues } = makeSendHarness({ member: true });
    const svc = makeSvc(db);
    const out = (await svc.sendMessage(USER, MATCH, '', undefined, GOOD)) as Record<
      string,
      unknown
    >;
    expect(insertedValues).toHaveLength(1);
    expect(insertedValues[0]).toMatchObject({
      match_id: MATCH,
      user_id: USER,
      content: '',
      client_message_id: null,
      attachment_path: GOOD,
    });
    expect(out.attachment_path).toBe(GOOD);
  });

  it('text+photo message carries both fields into the INSERT', async () => {
    const { db, insertedValues } = makeSendHarness({ member: true });
    const svc = makeSvc(db);
    await svc.sendMessage(USER, MATCH, 'nice shot', 'cmid-1', GOOD);
    expect(insertedValues[0]).toMatchObject({ content: 'nice shot', attachment_path: GOOD });
  });

  it('both empty (no text, no attachment) → 400 before any tx', async () => {
    const { db, insertedValues } = makeSendHarness({ member: true });
    const svc = makeSvc(db);
    await expect(svc.sendMessage(USER, MATCH, '')).rejects.toBeInstanceOf(BadRequestException);
    expect(insertedValues).toHaveLength(0);
  });

  it.each([
    ['venue path', `/media/venues/v1/${SHA}.jpg`],
    ['dispute path', `/media/disputes/${MATCH}/${SHA}.jpg`],
  ])('foreign attachment path (%s) → 400 before any tx', async (_label, path) => {
    const { db, insertedValues } = makeSendHarness({ member: true });
    const svc = makeSvc(db);
    await expect(svc.sendMessage(USER, MATCH, 'x', undefined, path)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(insertedValues).toHaveLength(0);
  });

  it('non-member with a VALID path → 403 from the tx membership guard', async () => {
    const { db, insertedValues } = makeSendHarness({ member: false });
    const svc = makeSvc(db);
    await expect(svc.sendMessage(USER, MATCH, '', undefined, GOOD)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(insertedValues).toHaveLength(0);
  });

  it('idempotent retry with an attachment reconciles to the original row (no second INSERT)', async () => {
    const existing = {
      id: '77777777-7777-4777-8777-777777777777',
      match_id: MATCH,
      user_id: USER,
      content: 'nice shot',
      attachment_path: GOOD,
      client_message_id: 'cmid-1',
      created_at: new Date(),
      user: { id: USER, full_name: 'U', handle: 'u', avatar_url: null },
    };
    const { db, insertedValues } = makeSendHarness({ member: true, existing });
    const svc = makeSvc(db);
    const out = (await svc.sendMessage(USER, MATCH, 'nice shot', 'cmid-1', GOOD)) as Record<
      string,
      unknown
    >;
    expect(out.id).toBe(existing.id);
    expect(insertedValues).toHaveLength(0);
  });

  it('foreign attachment path (other match id) → 400 before any tx (PR-Agent r1, run #275)', async () => {
    // The path must name THIS match: a member of two matches could otherwise
    // attach match B's photo to a match A message; match A members not in
    // match B would get a uniform 404 on serve forever.
    const { db, insertedValues } = makeSendHarness({ member: true });
    const svc = makeSvc(db);
    await expect(
      svc.sendMessage(USER, MATCH, 'x', undefined, `/media/chat/${OTHER_MATCH}/${SHA}.jpg`),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(insertedValues).toHaveLength(0);
  });
});
