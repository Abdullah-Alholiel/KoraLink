import { ConflictException } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import { createHash } from 'node:crypto';
import {
  MediaService,
  ORPHAN_CANDIDATE_LIMIT,
  ORPHAN_GRACE_HOURS,
  ORPHAN_LEG_LIMIT,
} from './media.service';
import { MediaOrphanScheduler } from './media.orphan-scheduler';
import {
  MAX_DISPUTE_UPLOAD_OBJECTS,
  StorageUploadRejectedError,
  StorageService,
} from '../../common/storage/storage.service';

/**
 * P2-428 (run #247) — dispute-evidence UPLOAD cap + orphan reaper.
 *
 * The attach path was already capped at MAX_DISPUTE_ATTACHMENTS (3) under the
 * dispute row lock (run #244); the UPLOAD path stored unlimited objects per
 * dispute. Now: putDisputeAttachment counts the stored objects under the
 * dispute prefix (ceiling MAX_DISPUTE_UPLOAD_OBJECTS, fail-open on list
 * errors) and a daily scheduler reaps terminal disputes' objects past the
 * 72h grace window (evidence entries are the source of truth).
 */

const DISPUTE_ID = '11111111-2222-4333-8444-555555555555';
const DISPUTE_PREFIX = `disputes/${DISPUTE_ID}/`;

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3,
]);

function makeStorage(): StorageService {
  const env: Record<string, string> = {
    S3_ENDPOINT: 'http://127.0.0.1:8333',
    S3_BUCKET_VENUES: 'koralink-venues',
    S3_BUCKET_AVATARS: 'koralink-avatars',
    S3_ACCESS_KEY: 'ak',
    S3_SECRET_KEY: 'sk',
  };
  return new StorageService({ get: (k: string) => env[k] } as never);
}

function listXml(prefix: string, keys: Array<[string, string]>): string {
  const body = keys
    .map(
      ([key, lm]) =>
        `<Contents><Key>${key}</Key><LastModified>${lm}</LastModified><Size>123</Size></Contents>`,
    )
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<ListBucketResult><Name>koralink-venues</Name>` +
    `<Prefix>${prefix}</Prefix><IsTruncated>false</IsTruncated>${body}</ListBucketResult>`
  );
}

describe('P2-428 constants', () => {
  it('upload ceiling and grace window are pinned', () => {
    expect(MAX_DISPUTE_UPLOAD_OBJECTS).toBe(12);
    expect(ORPHAN_GRACE_HOURS).toBe(72);
  });
});

describe('putDisputeAttachment per-dispute object cap (P2-428)', () => {
  const sha = 'a'.repeat(64);
  const sha2 = 'b'.repeat(64);

  function mockFetch(responses: Array<{ status: number; body: string }>): jest.SpyInstance {
    let i = 0;
    return jest.spyOn(global, 'fetch' as never).mockImplementation((async () => {
      const r = responses[Math.min(i++, responses.length - 1)];
      return new Response(r.body, { status: r.status });
    }) as never);
  }

  it('refuses the 13th DISTINCT object with the cap error', async () => {
    const storage = makeStorage();
    const existing = Array.from({ length: MAX_DISPUTE_UPLOAD_OBJECTS }, (_, i) => [
      `${DISPUTE_PREFIX}${(i + 1).toString(16).padStart(64, '0')}.jpg`,
      '2026-11-25T10:00:00.000Z',
    ]) as Array<[string, string]>;
    const fetchSpy = mockFetch([{ status: 200, body: listXml(DISPUTE_PREFIX, existing) }]);
    await expect(storage.putDisputeAttachment(DISPUTE_ID, PNG, undefined)).rejects.toThrow(
      `dispute upload cap reached (${MAX_DISPUTE_UPLOAD_OBJECTS} objects)`,
    );
    // Exactly ONE call happened (the LIST) — no PUT followed the refusal.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((fetchSpy.mock.calls[0]?.[0] as URL).toString()).toContain('list-type=2');
    fetchSpy.mockRestore();
  });

  it('a FULL prefix still accepts an identical-content retry (idempotent sha256 exemption)', async () => {
    const storage = makeStorage();
    const actualSha = createHash('sha256').update(PNG).digest('hex');
    // Prefix already holds the CEILING: 12 objects that are NOT our content,
    // PLUS our own content id (a prior upload of the same bytes) = the exact
    // branch the r2 review flagged: existing.length >= cap AND
    // existing.includes(uploadId) → the PUT must proceed.
    const others = Array.from({ length: MAX_DISPUTE_UPLOAD_OBJECTS }, (_, i) => [
      `${DISPUTE_PREFIX}${((i + 1).toString(16)).padStart(64, 'e')}.jpg`,
      '2026-11-25T10:00:00.000Z',
    ]) as Array<[string, string]>;
    const fetchSpy = mockFetch([
      { status: 200, body: listXml(DISPUTE_PREFIX, [...others, [`${DISPUTE_PREFIX}${actualSha}.png`, '2026-11-25T10:00:00.000Z']]) },
      { status: 200, body: '' },
    ]);
    const stored = await storage.putDisputeAttachment(DISPUTE_ID, PNG, undefined);
    expect(stored.path).toBe(`/media/disputes/${DISPUTE_ID}/${actualSha}.png`);
    // Call 1 = LIST, call 2 = PUT (the exemption let it through).
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((fetchSpy.mock.calls[1]?.[0] as URL).toString()).toContain(
      `/koralink-venues/disputes/${DISPUTE_ID}/${actualSha}.png`,
    );
    fetchSpy.mockRestore();
  });

  it('a distinct upload is REFUSED at exactly the ceiling even when the prefix is one short of it', async () => {
    const storage = makeStorage();
    const actualSha = createHash('sha256').update(PNG).digest('hex');
    const others = Array.from({ length: MAX_DISPUTE_UPLOAD_OBJECTS }, (_, i) => [
      `${DISPUTE_PREFIX}${((i + 1).toString(16)).padStart(64, 'd')}.jpg`,
      '2026-11-25T10:00:00.000Z',
    ]) as Array<[string, string]>;
    const fetchSpy = mockFetch([
      { status: 200, body: listXml(DISPUTE_PREFIX, others) },
    ]);
    await expect(storage.putDisputeAttachment(DISPUTE_ID, PNG, undefined)).rejects.toThrow(
      `dispute upload cap reached (${MAX_DISPUTE_UPLOAD_OBJECTS} objects)`,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1); // LIST only — no PUT
    void actualSha;
    fetchSpy.mockRestore();
  });

  it('map: the service turns the storage cap error into a 409 ConflictException', async () => {
    const rows = [{ id: DISPUTE_ID, match_id: 'm1' }];
    const db = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue(rows),
          }),
        }),
      }),
    };
    const storage = {
      listDisputeObjects: jest.fn().mockResolvedValue([]),
      putDisputeAttachment: jest
        .fn()
        .mockRejectedValue(
          new StorageUploadRejectedError(
            'surface-cap',
            `dispute upload cap reached (${MAX_DISPUTE_UPLOAD_OBJECTS} objects)`,
          ),
        ),
      deleteDisputeAttachment: jest.fn(),
    } as unknown as StorageService;
    const svc = new MediaService(db as never, storage);
    await expect(
      svc.uploadDisputeAttachment('u1', 'Player', DISPUTE_ID, {
        buffer: Buffer.from('fake'),
        size: 10,
        mimetype: 'image/png',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a listing failure fails OPEN — the upload proceeds to the PUT (never a cap error)', async () => {
    const storage = makeStorage();
    const fetchSpy = jest
      .spyOn(global, 'fetch' as never)
      .mockRejectedValue(new Error('storage down') as never);
    // The fail-open CONTRACT pinned exactly (PR-Agent r3 MINOR): the thrown
    // error must NOT be the cap error — a listing hiccup must never masquerade
    // as "you hit the ceiling". The PUT itself then fails on the same down
    // storage (storage-class error), which is the correct observable.
    await expect(storage.putDisputeAttachment(DISPUTE_ID, PNG, undefined)).rejects.not.toThrow(
      /cap reached/u,
    );
    expect(fetchSpy).toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('listDisputeObjects XML parsing (P2-428)', () => {
  it('parses per-Contents LastModified and strips the prefix into upload ids', async () => {
    const storage = makeStorage();
    const lmA = '2026-11-25T10:00:00.000Z';
    const lmB = '2026-11-28T12:30:00.000Z';
    const fetchSpy = jest
      .spyOn(global, 'fetch' as never)
      .mockImplementation((async () =>
        new Response(
          listXml(DISPUTE_PREFIX, [
            [`${DISPUTE_PREFIX}${'a'.repeat(64)}.jpg`, lmA],
            [`${DISPUTE_PREFIX}${'b'.repeat(64)}.png`, lmB],
          ]),
          { status: 200 },
        )) as never);
    const objects = await storage.listDisputeObjects(DISPUTE_PREFIX);
    expect(objects).toHaveLength(2);
    expect(objects[0]?.uploadId).toBe('a'.repeat(64));
    expect(objects[0]?.lastModified?.toISOString()).toBe(lmA);
    expect(objects[1]?.uploadId).toBe('b'.repeat(64));
    expect(objects[1]?.lastModified?.toISOString()).toBe(lmB);
    fetchSpy.mockRestore();
  });

  it('canonical query params are SORTED by key name (SigV4 requirement, PR-Agent r1)', async () => {
    const storage = makeStorage();
    const seenQueryStrings: string[] = [];
    const fetchSpy = jest
      .spyOn(global, 'fetch' as never)
      .mockImplementation((async (url: URL) => {
        // Page 1: no token; page 2: token present → both must be sorted.
        seenQueryStrings.push(url.searchParams.toString() ? url.pathname + url.search : url.pathname);
        if (seenQueryStrings.length === 1) {
          return new Response(
            listXml(DISPUTE_PREFIX, [[`${DISPUTE_PREFIX}${'a'.repeat(64)}.jpg`, '2026-11-25T10:00:00.000Z']])
              .replace('<IsTruncated>false</IsTruncated>', '<IsTruncated>true</IsTruncated>') +
              `<NextContinuationToken>tok/1+ b==</NextContinuationToken>`,
            { status: 200 },
          );
        }
        return new Response(listXml(DISPUTE_PREFIX, []), { status: 200 });
      }) as never);
    await storage.listDisputeObjects(DISPUTE_PREFIX);
    expect(seenQueryStrings.length).toBe(2);
    const q2 = seenQueryStrings[1] ?? '';
    const paramOrder = q2
      .split('?')[1] ?? '';
    const keys = paramOrder.split('&').map((p) => decodeURIComponent(p.split('=')[0] ?? ''));
    expect(keys).toEqual([...keys].sort());
    expect(keys[0]).toBe('continuation-token');
    fetchSpy.mockRestore();
  });

  it('refuses non-disputes prefixes without any storage call', async () => {
    const storage = makeStorage();
    const fetchSpy = jest.spyOn(global, 'fetch' as never);
    expect(await storage.listDisputeObjects('venues/some/')).toEqual([]);
    expect(await storage.listDisputeObjects('/etc/')).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('reapOrphanDisputeAttachments (P2-428)', () => {
  const HOURS = 3_600_000;

  function makeDb(rows: Array<{ id: string; evidence: unknown; updatedAt: Date }>) {
    return {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockResolvedValue(rows),
        }),
      }),
    };
  }

  function makeStorageMock() {
    return {
      // Run #279: the reaper consumes the CHECKED lister — mocks must carry
      // the `{ listed, objects }` envelope (listed:true = proved complete).
      listDisputeObjectsChecked: jest.fn().mockResolvedValue({
        listed: true,
        objects: [
          { key: `${DISPUTE_PREFIX}${'a'.repeat(64)}.jpg`, uploadId: 'a'.repeat(64), lastModified: new Date() },
        ],
      }),
      deleteDisputeAttachment: jest.fn().mockResolvedValue(undefined),
    } as unknown as StorageService;
  }

  it('deletes objects of a TERMINAL dispute with no attach evidence past the grace window', async () => {
    const storage = makeStorageMock();
    (storage.listDisputeObjectsChecked as jest.Mock).mockResolvedValue({
      listed: true,
      objects: [
        {
          key: `${DISPUTE_PREFIX}${'a'.repeat(64)}.jpg`,
          uploadId: 'a'.repeat(64),
          lastModified: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS),
        },
      ],
    });
    const db = makeDb([
      {
        id: DISPUTE_ID,
        evidence: [{ action: 'appeal', reason: 'x', at: new Date().toISOString() }],
        updatedAt: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS),
      },
    ]);
    const svc = new MediaService(db as never, storage);
    expect(await svc.reapOrphanDisputeAttachments()).toBe(1);
    expect(storage.deleteDisputeAttachment).toHaveBeenCalledWith(
      `/media/${DISPUTE_PREFIX}${'a'.repeat(64)}.jpg`,
    );
  });

  it('object-age floor: a FRESH object on an orphan dispute is spared (PR-Agent r1)', async () => {
    const storage = makeStorageMock();
    (storage.listDisputeObjectsChecked as jest.Mock).mockResolvedValue({
      listed: true,
      objects: [
        {
          key: `${DISPUTE_PREFIX}fresh.jpg`,
          uploadId: 'fresh',
          lastModified: new Date(Date.now() - 2 * HOURS), // inside grace
        },
        {
          key: `${DISPUTE_PREFIX}old.jpg`,
          uploadId: 'old',
          lastModified: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 1) * HOURS),
        },
      ],
    });
    const db = makeDb([
      {
        id: DISPUTE_ID,
        evidence: [],
        updatedAt: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS),
      },
    ]);
    const svc = new MediaService(db as never, storage);
    expect(await svc.reapOrphanDisputeAttachments()).toBe(1);
    expect(storage.deleteDisputeAttachment).toHaveBeenCalledWith(`/media/${DISPUTE_PREFIX}old.jpg`);
    expect(storage.deleteDisputeAttachment).not.toHaveBeenCalledWith(`/media/${DISPUTE_PREFIX}fresh.jpg`);
  });

  it('an object with UNKNOWN age (null LastModified) is never deleted', async () => {
    const storage = makeStorageMock();
    (storage.listDisputeObjectsChecked as jest.Mock).mockResolvedValue({
      listed: true,
      objects: [{ key: `${DISPUTE_PREFIX}unknown.jpg`, uploadId: 'unknown', lastModified: null }],
    });
    const db = makeDb([
      {
        id: DISPUTE_ID,
        evidence: [],
        updatedAt: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS),
      },
    ]);
    const svc = new MediaService(db as never, storage);
    expect(await svc.reapOrphanDisputeAttachments()).toBe(0);
  });

  it('spares a TERMINAL dispute whose newest attach entry is INSIDE the grace window', async () => {
    const storage = makeStorageMock();
    const db = makeDb([
      {
        id: DISPUTE_ID,
        evidence: [
          { action: 'appeal', at: new Date().toISOString() },
          { action: 'attach', paths: ['/media/x.jpg'], at: new Date(Date.now() - 2 * HOURS).toISOString() },
        ],
        updatedAt: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS),
      },
    ]);
    const svc = new MediaService(db as never, storage);
    expect(await svc.reapOrphanDisputeAttachments()).toBe(0);
    expect(storage.deleteDisputeAttachment).not.toHaveBeenCalled();
  });

  it('reaps when the newest attach entry itself is past the grace window', async () => {
    const storage = makeStorageMock();
    (storage.listDisputeObjectsChecked as jest.Mock).mockResolvedValue({
      listed: true,
      objects: [
        {
          key: `${DISPUTE_PREFIX}${'a'.repeat(64)}.jpg`,
          uploadId: 'a'.repeat(64),
          lastModified: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 3) * HOURS),
        },
      ],
    });
    const db = makeDb([
      {
        id: DISPUTE_ID,
        evidence: [
          { action: 'attach', paths: ['/media/x.jpg'], at: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 2) * HOURS).toISOString() },
        ],
        updatedAt: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 2) * HOURS),
      },
    ]);
    const svc = new MediaService(db as never, storage);
    expect(await svc.reapOrphanDisputeAttachments()).toBe(1);
  });

  it('continues past a failing delete and reports only successes', async () => {
    const storage = makeStorageMock();
    const old = new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS);
    (storage.listDisputeObjectsChecked as jest.Mock).mockResolvedValue({
      listed: true,
      objects: [
        { key: `${DISPUTE_PREFIX}k1.jpg`, uploadId: 'k1', lastModified: old },
        { key: `${DISPUTE_PREFIX}k2.jpg`, uploadId: 'k2', lastModified: old },
        { key: `${DISPUTE_PREFIX}k3.jpg`, uploadId: 'k3', lastModified: old },
      ],
    });
    (storage.deleteDisputeAttachment as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    const db = makeDb([
      {
        id: DISPUTE_ID,
        evidence: [],
        updatedAt: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS),
      },
    ]);
    const svc = new MediaService(db as never, storage);
    expect(await svc.reapOrphanDisputeAttachments()).toBe(2);
  });

  it('an empty dispute list deletes nothing and resolves (tick never throws)', async () => {
    const storage = makeStorageMock();
    const db = makeDb([]);
    const svc = new MediaService(db as never, storage);
    expect(await svc.reapOrphanDisputeAttachments()).toBe(0);
  });

  // Run #279 (Reviewer A): a dispute-prefix listing outage must SKIP the
  // prefix (never delete from an unproved/partial list) AND fire the Sentry
  // signal — under the old fail-open lister this path was unreachable.
  it('a listed:false dispute listing skips the prefix and fires the signal (run #279)', async () => {
    const sentry = jest.spyOn(Sentry, 'captureMessage').mockImplementation(() => '');
    const storage = makeStorageMock();
    (storage.listDisputeObjectsChecked as jest.Mock).mockResolvedValue({
      listed: false,
      objects: [],
    });
    const db = makeDb([
      {
        id: DISPUTE_ID,
        evidence: [],
        updatedAt: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS),
      },
    ]);
    const svc = new MediaService(db as never, storage);
    expect(await svc.reapOrphanDisputeAttachments()).toBe(0); // outage ⇒ NO delete
    expect(storage.deleteDisputeAttachment).not.toHaveBeenCalled();
    expect(sentry).toHaveBeenCalledWith(
      expect.stringContaining('prefix list(s) failed'),
      expect.objectContaining({ tags: { scope: 'media.orphanReaper' } }),
    );
    sentry.mockRestore();
  });
});

describe('reapOrphanChatAttachments (P2-479)', () => {
  const HOURS = 3_600_000;
  const MATCH = 'aaaaaaa1-1111-4111-8111-111111111111';
  const SHA = 'a'.repeat(64);
  const GONE_MATCH = 'ddddddd4-4444-4444-8444-444444444444';
  const OLD = new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS);
  const FRESH = new Date(Date.now() - 2 * HOURS);

  /**
   * The chat reaper hits the DB in sequence: first the terminal-match
   * select (leg A), then (only when bucket candidates exist) the live-id
   * IN select (leg B). This mock resolves them in call order.
   */
  function makeChatDb(
    staleRows: Array<{ id: string; updatedAt: Date }>,
    existingRows: Array<{ id: string }> = [],
  ) {
    const results = [staleRows, existingRows];
    let i = 0;
    return {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          // P2-484 (run #277): leg A ends .orderBy().limit(…) while leg B is
          // awaited straight off .where(…) — the mock is a thenable hybrid.
          where: jest.fn().mockImplementation(() => {
            const res = Promise.resolve(results[Math.min(i++, 1)]);
            return {
              orderBy: jest.fn().mockReturnValue({
                limit: jest.fn().mockReturnValue({
                  // P2-484 r1: the bounded window ROTATES via .offset(...)
                  offset: jest.fn(() => res),
                }),
              }),
              then: (
                onFulfilled: (v: unknown) => unknown,
                onRejected?: (e: unknown) => unknown,
              ) => res.then(onFulfilled, onRejected),
            };
          }),
        }),
      }),
    } as never;
  }

  function makeChatStorage(objects: Array<{ key: string; lastModified: Date | null }>) {
    return {
      // Run #279: the reaper consumes the CHECKED lister — mocks must carry
      // the `{ listed, objects }` envelope (listed:true = proved complete).
      listChatObjectsChecked: jest
        .fn()
        .mockResolvedValue({
          listed: true,
          objects: objects.map((o) => ({ key: o.key, uploadId: 'u', lastModified: o.lastModified })),
        }),
      deleteChatImage: jest.fn().mockResolvedValue(undefined),
    } as unknown as StorageService;
  }

  it('deletes chat objects of a COMPLETED match past the grace window (leg A)', async () => {
    const storage = makeChatStorage([
      { key: `chat/${MATCH}/${SHA}.jpg`, lastModified: OLD },
    ]);
    const svc = new MediaService(
      makeChatDb([{ id: MATCH, updatedAt: OLD }], [{ id: MATCH }]) as never,
      storage,
    );
    expect(await svc.reapOrphanChatAttachments()).toBe(1);
    expect(storage.deleteChatImage).toHaveBeenCalledWith(`/media/chat/${MATCH}/${SHA}.jpg`);
  });

  it('per-object age floor: a photo sent inside the grace window is spared', async () => {
    const storage = makeChatStorage([
      { key: `chat/${MATCH}/${SHA}.jpg`, lastModified: FRESH },
    ]);
    const svc = new MediaService(
      makeChatDb([{ id: MATCH, updatedAt: OLD }], [{ id: MATCH }]) as never,
      storage,
    );
    expect(await svc.reapOrphanChatAttachments()).toBe(0);
    expect(storage.deleteChatImage).not.toHaveBeenCalled();
  });

  it('a LIVE match prefix is never touched (not terminal, exists)', async () => {
    const storage = makeChatStorage([
      { key: `chat/${MATCH}/${SHA}.jpg`, lastModified: OLD },
    ]);
    // Leg A returns [] (match not terminal); leg B returns the row (exists).
    const svc = new MediaService(makeChatDb([], [{ id: MATCH }]) as never, storage);
    expect(await svc.reapOrphanChatAttachments()).toBe(0);
    expect(storage.deleteChatImage).not.toHaveBeenCalled();
  });

  it('a prefix whose match row is GONE (hard-delete/purge) is reaped (leg B)', async () => {
    const storage = makeChatStorage([
      { key: `chat/${GONE_MATCH}/${SHA}.png`, lastModified: OLD },
    ]);
    const svc = new MediaService(makeChatDb([], []) as never, storage);
    expect(await svc.reapOrphanChatAttachments()).toBe(1);
    expect(storage.deleteChatImage).toHaveBeenCalledWith(`/media/chat/${GONE_MATCH}/${SHA}.png`);
  });

  it('non-UUID prefix ids are skipped without any delete (foreign/tempered keys)', async () => {
    const storage = makeChatStorage([
      { key: 'chat/not-a-uuid/x.jpg', lastModified: OLD },
    ]);
    const svc = new MediaService(makeChatDb([], []) as never, storage);
    expect(await svc.reapOrphanChatAttachments()).toBe(0);
    expect(storage.deleteChatImage).not.toHaveBeenCalled();
  });

  it('a NULL lastModified object is spared (fail-safe)', async () => {
    const storage = makeChatStorage([{ key: `chat/${MATCH}/${SHA}.jpg`, lastModified: null }]);
    const svc = new MediaService(
      makeChatDb([{ id: MATCH, updatedAt: OLD }], [{ id: MATCH }]) as never,
      storage,
    );
    expect(await svc.reapOrphanChatAttachments()).toBe(0);
  });

  it('a storage list failure never throws (tick stays green)', async () => {
    const storage = makeChatStorage([]);
    (storage.listChatObjectsChecked as jest.Mock).mockRejectedValue(new Error('storage down'));
    const svc = new MediaService(makeChatDb([{ id: MATCH, updatedAt: OLD }]) as never, storage);
    await expect(svc.reapOrphanChatAttachments()).resolves.toBe(0);
  });

  it('a prefix LIST outage fires the tick-level Sentry signal (PR-Agent r2, run #276)', async () => {
    const sentry = jest.spyOn(Sentry, 'captureMessage').mockImplementation(() => '');
    const storage = makeChatStorage([]);
    (storage.listChatObjectsChecked as jest.Mock).mockRejectedValue(new Error('storage down'));
    const svc = new MediaService(makeChatDb([{ id: MATCH, updatedAt: OLD }]) as never, storage);
    await svc.reapOrphanChatAttachments();
    expect(sentry).toHaveBeenCalledWith(
      expect.stringContaining('prefix list(s) failed'),
      expect.objectContaining({ tags: { scope: 'media.chatOrphanReaper' } }),
    );
    sentry.mockRestore();
  });

  // Run #279 (Reviewer A): the fail-open lister swallowed storage errors into
  // `[]`, so `listed:false` could NEVER fire — these two pins lock the live
  // signal path (listed:false now reaches both the warn log and Sentry).
  it('a listed:false envelope (unproved listing) fires the tick-level signal (run #279)', async () => {
    const sentry = jest.spyOn(Sentry, 'captureMessage').mockImplementation(() => '');
    const storage = makeChatStorage([{ key: `chat/${MATCH}/${SHA}.jpg`, lastModified: OLD }]);
    (storage.listChatObjectsChecked as jest.Mock).mockResolvedValue({
      listed: false,
      objects: [],
    });
    const svc = new MediaService(makeChatDb([{ id: MATCH, updatedAt: OLD }]) as never, storage);
    expect(await svc.reapOrphanChatAttachments()).toBe(0); // outage ⇒ NO delete
    expect(storage.deleteChatImage).not.toHaveBeenCalled();
    expect(sentry).toHaveBeenCalledWith(
      expect.stringContaining('prefix list(s) failed'),
      expect.objectContaining({ tags: { scope: 'media.chatOrphanReaper' } }),
    );
    sentry.mockRestore();
  });

  it('LEG B bucket-wide list outage skips the leg and fires the signal (run #279)', async () => {
    const sentry = jest.spyOn(Sentry, 'captureMessage').mockImplementation(() => '');
    const storage = makeChatStorage([{ key: `chat/${GONE_MATCH}/${SHA}.png`, lastModified: OLD }]);
    // Leg B's bucket-wide call is the one with prefix 'chat/'; per-prefix leg A
    // calls (if any) keep listed:true. Here leg A has no stale rows, so the
    // ONLY call is the bucket-wide one — simulate its outage.
    (storage.listChatObjectsChecked as jest.Mock).mockImplementation((prefix: string) =>
      prefix === 'chat/'
        ? Promise.resolve({ listed: false, objects: [] })
        : Promise.resolve({ listed: true, objects: [] }),
    );
    const svc = new MediaService(makeChatDb([], []) as never, storage);
    expect(await svc.reapOrphanChatAttachments()).toBe(0); // outage ⇒ no candidate sweep
    expect(storage.deleteChatImage).not.toHaveBeenCalled();
    expect(sentry).toHaveBeenCalledWith(
      expect.stringContaining('prefix list(s) failed'),
      expect.objectContaining({ tags: { scope: 'media.chatOrphanReaper' } }),
    );
    sentry.mockRestore();
  });

  it('a clean sweep fires NO Sentry message (no noise on the happy path)', async () => {
    const sentry = jest.spyOn(Sentry, 'captureMessage').mockImplementation(() => '');
    const storage = makeChatStorage([
      { key: `chat/${MATCH}/${SHA}.jpg`, lastModified: OLD },
    ]);
    const svc = new MediaService(
      makeChatDb([{ id: MATCH, updatedAt: OLD }], [{ id: MATCH }]) as never,
      storage,
    );
    expect(await svc.reapOrphanChatAttachments()).toBe(1);
    expect(sentry).not.toHaveBeenCalled();
    sentry.mockRestore();
  });
});

describe('MediaOrphanScheduler (P2-428)', () => {
  it('calls the reaper and logs deletions', async () => {
    const media = { reapOrphanDisputeAttachments: jest.fn().mockResolvedValue(3) };
    const scheduler = new MediaOrphanScheduler(media as never);
    await scheduler.handleOrphanSweep();
    expect(media.reapOrphanDisputeAttachments).toHaveBeenCalledTimes(1);
  });

  it('calls the P2-479 chat reaper from the 06:37 tick and logs deletions', async () => {
    const media = { reapOrphanChatAttachments: jest.fn().mockResolvedValue(2) };
    const scheduler = new MediaOrphanScheduler(media as never);
    await scheduler.handleChatOrphanSweep();
    expect(media.reapOrphanChatAttachments).toHaveBeenCalledTimes(1);
  });

  it('a chat-reaper rejection never escapes the tick', async () => {
    const media = { reapOrphanChatAttachments: jest.fn().mockRejectedValue(new Error('down')) };
    const scheduler = new MediaOrphanScheduler(media as never);
    await expect(scheduler.handleChatOrphanSweep()).resolves.toBeUndefined();
  });


  it('a reaper rejection never escapes the tick', async () => {
    const media = { reapOrphanDisputeAttachments: jest.fn().mockRejectedValue(new Error('down')) };
    const scheduler = new MediaOrphanScheduler(media as never);
    await expect(scheduler.handleOrphanSweep()).resolves.toBeUndefined();
  });
});

// ── P2-484 (run #277): reaper input bounds ─────────────────────────────────

describe('chat reaper bounds (P2-484, run #277)', () => {
  const uuid = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

  it('LEG A select is ordered + capped (OLDEST first, limit in the builder chain)', async () => {
    const rows = [{ id: 'aaaaaaa1-1111-4111-8111-111111111111', updatedAt: new Date() }];
    const orderBy = jest.fn().mockReturnThis();
    const limit = jest.fn().mockReturnThis();
    const offset = jest.fn().mockResolvedValue(rows);
    const where = jest.fn(() => ({ orderBy, limit, offset }));
    const db = {
      select: jest.fn().mockReturnValue({ from: jest.fn().mockReturnValue({ where }) }),
    };
    const svc = new MediaService(db as never, {
      listChatObjectsChecked: jest.fn().mockResolvedValue({ listed: true, objects: [] }),
    } as never);
    await svc.reapOrphanChatAttachments();
    expect(orderBy).toHaveBeenCalled();
    expect(limit).toHaveBeenCalledWith(ORPHAN_LEG_LIMIT);
    expect(offset).toHaveBeenCalledWith(0);
    expect(ORPHAN_LEG_LIMIT).toBeGreaterThan(0);
  });

  it('LEG A window ROTATES: offset advances across ticks instead of re-selecting rows 1..1000 forever (PR-Agent r1)', async () => {
    const fullWindow = Array.from({ length: ORPHAN_LEG_LIMIT }, (_, i) => ({
      id: uuid(i),
      updatedAt: new Date(Date.now() - 999 * 3_600_000),
    }));
    const orderBy = jest.fn().mockReturnThis();
    const limit = jest.fn().mockReturnThis();
    const offset = jest.fn().mockResolvedValue(fullWindow); // every tick returns a full window
    const where = jest.fn(() => ({ orderBy, limit, offset }));
    const db = {
      select: jest.fn().mockReturnValue({ from: jest.fn().mockReturnValue({ where }) }),
    };
    const svc = new MediaService(db as never, {
      listChatObjectsChecked: jest.fn().mockResolvedValue({ listed: true, objects: [] }),
      deleteChatImage: jest.fn().mockResolvedValue(undefined),
    } as never);
    await svc.reapOrphanChatAttachments();
    expect(offset).toHaveBeenLastCalledWith(0);
    await svc.reapOrphanChatAttachments();
    expect(offset).toHaveBeenLastCalledWith(ORPHAN_LEG_LIMIT); // second tick walks the NEXT window
    await svc.reapOrphanChatAttachments();
    expect(offset).toHaveBeenLastCalledWith(2 * ORPHAN_LEG_LIMIT);
  });

  it('LEG A offset RESETS when a tick sees a partial window (set covered)', async () => {
    const full = Array.from({ length: ORPHAN_LEG_LIMIT }, (_, i) => ({
      id: uuid(1000 + i),
      updatedAt: new Date(Date.now() - 999 * 3_600_000),
    }));
    const tail = full.slice(0, 10); // after the set shrinks, a partial window arrives
    const orderBy = jest.fn().mockReturnThis();
    const limit = jest.fn().mockReturnThis();
    const offset = jest
      .fn()
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce(tail);
    const where = jest.fn(() => ({ orderBy, limit, offset }));
    const db = {
      select: jest.fn().mockReturnValue({ from: jest.fn().mockReturnValue({ where }) }),
    };
    const svc = new MediaService(db as never, {
      listChatObjectsChecked: jest.fn().mockResolvedValue({ listed: true, objects: [] }),
      deleteChatImage: jest.fn().mockResolvedValue(undefined),
    } as never);
    await svc.reapOrphanChatAttachments(); // offset(0) → full → offset field = LIMIT
    await svc.reapOrphanChatAttachments(); // offset(LIMIT) → partial → field resets to 0
    await svc.reapOrphanChatAttachments(); // proves the reset: queried at offset 0 again
    expect(offset).toHaveBeenLastCalledWith(0);
  });

  it('LEG B candidates are capped before the IN query (ORPHAN_CANDIDATE_LIMIT)', async () => {
    const objects = Array.from({ length: ORPHAN_CANDIDATE_LIMIT + 50 }, (_, i) => ({
      key: `chat/${uuid(i)}/obj.jpg`,
      uploadId: 'u',
      lastModified: new Date(Date.now() - 999 * 3_600_000),
    }));
    const inWhere = jest.fn().mockResolvedValue([]); // leg B IN query: no live rows → all candidates ownerless
    const orderBy = jest.fn().mockReturnThis();
    const limit = jest.fn().mockReturnThis();
    const offset = jest.fn().mockResolvedValue([]); // leg A returns none
    const db = {
      select: jest
        .fn()
        .mockReturnValueOnce({ from: jest.fn().mockReturnValue({ where: jest.fn(() => ({ orderBy, limit, offset })) }) })
        .mockReturnValueOnce({ from: jest.fn().mockReturnValue({ where: inWhere }) }),
    };
    const svc = new MediaService(db as never, {
      // Real shape: the prefix list returns only that prefix's objects.
      listChatObjectsChecked: jest.fn((prefix: string) =>
        Promise.resolve({
          listed: true,
          objects: objects.filter((o) => o.key.startsWith(prefix)),
        }),
      ),
      deleteChatImage: jest.fn().mockResolvedValue(undefined),
    } as never);
    // First tick (offset 0): exactly ORPHAN_CANDIDATE_LIMIT prefixes processed.
    const deleted = await svc.reapOrphanChatAttachments();
    expect(inWhere).toHaveBeenCalledTimes(1); // the IN query was issued once
    expect(deleted).toBeLessThanOrEqual(ORPHAN_CANDIDATE_LIMIT);
    expect(deleted).toBe(ORPHAN_CANDIDATE_LIMIT); // 2050 candidates → 2000 processed this tick
    expect(ORPHAN_CANDIDATE_LIMIT).toBeGreaterThan(0);
  });

  it('LEG B window ROTATES: second tick processes the NEXT candidate slice (PR-Agent r1)', async () => {
    const total = ORPHAN_CANDIDATE_LIMIT + 500;
    const objects = Array.from({ length: total }, (_, i) => ({
      key: `chat/${uuid(i)}/obj.jpg`,
      uploadId: 'u',
      lastModified: new Date(Date.now() - 999 * 3_600_000),
    }));
    const inWhere = jest.fn().mockResolvedValue([]);
    // Thenable hybrid serves BOTH legs on every tick: leg A walks
    // .orderBy().limit().offset(...) (resolving []), leg B awaits the
    // where-result directly (also []) — unlimited ticks, one chain.
    const orderBy = jest.fn().mockReturnThis();
    const limit = jest.fn().mockReturnThis();
    const offset = jest.fn().mockReturnThis();
    const where = jest.fn(() => {
      const res = Promise.resolve([] as unknown[]);
      return {
        orderBy: jest.fn(() => ({ limit: jest.fn(() => ({ offset: jest.fn(() => res) })) })),
        then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => res.then(onF, onR),
      };
    });
    const db = {
      select: jest.fn().mockReturnValue({ from: jest.fn().mockReturnValue({ where }) }),
    };
    const svc = new MediaService(db as never, {
      listChatObjectsChecked: jest.fn((prefix: string) =>
        Promise.resolve({
          listed: true,
          objects: objects.filter((o) => o.key.startsWith(prefix)),
        }),
      ),
      deleteChatImage: jest.fn().mockResolvedValue(undefined),
    } as never);
    const tick1 = await svc.reapOrphanChatAttachments();
    const tick2 = await svc.reapOrphanChatAttachments();
    expect(tick1).toBe(ORPHAN_CANDIDATE_LIMIT);
    expect(tick2).toBe(ORPHAN_CANDIDATE_LIMIT);
    // Coverage guarantee (PR-Agent r1): tick 1 walked candidates [0..1999];
    // tick 2 wrapped and walked [2000..2499] + [0..1499] — so EVERY one of
    // the 2500 candidates was visited within 2 ticks (re-visits after
    // wrapping are harmless: the per-object age floor protects anything
    // live, and in production reaped prefixes shrink the candidate set).
    // Work stays bounded at exactly the cap per tick.
    const del = (svc as unknown as { storage: { deleteChatImage: jest.Mock } }).storage;
    const keys = del.deleteChatImage.mock.calls.map((c) => c[0] as string);
    expect(new Set(keys).size).toBe(total); // full coverage — no candidate starved
    expect(keys.length).toBe(2 * ORPHAN_CANDIDATE_LIMIT); // bounded per tick
  });
});
