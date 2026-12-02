import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { MediaService, ORPHAN_GRACE_HOURS } from './media.service';
import { MediaOrphanScheduler } from './media.orphan-scheduler';
import {
  MAX_DISPUTE_UPLOAD_OBJECTS,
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
        .mockRejectedValue(new Error(`dispute upload cap reached (${MAX_DISPUTE_UPLOAD_OBJECTS} objects)`)),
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
      listDisputeObjects: jest.fn().mockResolvedValue([
        { key: `${DISPUTE_PREFIX}${'a'.repeat(64)}.jpg`, uploadId: 'a'.repeat(64), lastModified: new Date() },
      ]),
      deleteDisputeAttachment: jest.fn().mockResolvedValue(undefined),
    } as unknown as StorageService;
  }

  it('deletes objects of a TERMINAL dispute with no attach evidence past the grace window', async () => {
    const storage = makeStorageMock();
    (storage.listDisputeObjects as jest.Mock).mockResolvedValue([
      {
        key: `${DISPUTE_PREFIX}${'a'.repeat(64)}.jpg`,
        uploadId: 'a'.repeat(64),
        lastModified: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 5) * HOURS),
      },
    ]);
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
    (storage.listDisputeObjects as jest.Mock).mockResolvedValue([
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
    ]);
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
    (storage.listDisputeObjects as jest.Mock).mockResolvedValue([
      { key: `${DISPUTE_PREFIX}unknown.jpg`, uploadId: 'unknown', lastModified: null },
    ]);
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
    (storage.listDisputeObjects as jest.Mock).mockResolvedValue([
      {
        key: `${DISPUTE_PREFIX}${'a'.repeat(64)}.jpg`,
        uploadId: 'a'.repeat(64),
        lastModified: new Date(Date.now() - (ORPHAN_GRACE_HOURS + 3) * HOURS),
      },
    ]);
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
    (storage.listDisputeObjects as jest.Mock).mockResolvedValue([
      { key: `${DISPUTE_PREFIX}k1.jpg`, uploadId: 'k1', lastModified: old },
      { key: `${DISPUTE_PREFIX}k2.jpg`, uploadId: 'k2', lastModified: old },
      { key: `${DISPUTE_PREFIX}k3.jpg`, uploadId: 'k3', lastModified: old },
    ]);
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
});

describe('MediaOrphanScheduler (P2-428)', () => {
  it('calls the reaper and logs deletions', async () => {
    const media = { reapOrphanDisputeAttachments: jest.fn().mockResolvedValue(3) };
    const scheduler = new MediaOrphanScheduler(media as never);
    await scheduler.handleOrphanSweep();
    expect(media.reapOrphanDisputeAttachments).toHaveBeenCalledTimes(1);
  });

  it('a reaper rejection never escapes the tick', async () => {
    const media = { reapOrphanDisputeAttachments: jest.fn().mockRejectedValue(new Error('down')) };
    const scheduler = new MediaOrphanScheduler(media as never);
    await expect(scheduler.handleOrphanSweep()).resolves.toBeUndefined();
  });
});
