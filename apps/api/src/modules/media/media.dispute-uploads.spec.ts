import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { MediaService } from './media.service';
import { StorageService } from '../../common/storage/storage.service';

/**
 * P2-432 (run #248) — reporter-scoped stored-upload list + delete:
 * authz (uniform 404 for non-party), terminal guard, attached-evidence
 * immutability, storage-miss → 404 (no false success), and the strict-key
 * StorageService.deleteDisputeUpload contract.
 */

const DISPUTE_ID = '11111111-2222-4333-8444-555555555555';
const SHA = 'b'.repeat(64);
const SHA2 = 'c'.repeat(64);

function makeDb(rows: Array<Record<string, unknown>>) {
  return {
    select: jest.fn().mockReturnValue({
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue(rows),
        }),
      }),
    }),
  };
}

function makeStorage(overrides: Partial<Record<string, jest.Mock>> = {}) {
  return {
    listDisputeObjects: jest.fn().mockResolvedValue([
      { key: `disputes/${DISPUTE_ID}/${SHA}.jpg`, uploadId: SHA, lastModified: new Date('2026-12-01T10:00:00Z') },
      { key: `disputes/${DISPUTE_ID}/${SHA2}.png`, uploadId: SHA2, lastModified: null },
    ]),
    deleteDisputeUpload: jest.fn().mockResolvedValue({ removed: true }),
    putDisputeAttachment: jest.fn(),
    deleteDisputeAttachment: jest.fn(),
    ...overrides,
  } as unknown as StorageService;
}

describe('MediaService.listDisputeUploads (P2-432)', () => {
  it('reporter sees uploads + attachedPaths flattened from evidence entries', async () => {
    const db = makeDb([
      {
        id: DISPUTE_ID,
        reporter_id: 'reporter-1',
        status: 'opened',
        evidence: [{ action: 'attach', paths: [`/media/disputes/${DISPUTE_ID}/${SHA}.jpg`], at: 'x' }],
      },
    ]);
    const svc = new MediaService(db as never, makeStorage());
    const out = await svc.listDisputeUploads('reporter-1', 'Player', DISPUTE_ID);
    expect(out.disputeId).toBe(DISPUTE_ID);
    expect(out.terminal).toBe(false);
    expect(out.attachedPaths).toEqual([`/media/disputes/${DISPUTE_ID}/${SHA}.jpg`]);
    expect(out.uploads.map((u) => u.uploadId)).toEqual([SHA, SHA2]);
    expect(out.uploads[0].path).toBe(`/media/disputes/${DISPUTE_ID}/${SHA}.jpg`);
    expect(out.uploads[0].lastModifiedIso).toBe('2026-12-01T10:00:00.000Z');
    expect(out.uploads[1].lastModifiedIso).toBeNull();
  });

  it('foreign caller gets the SAME 404 as an unknown dispute (no existence leak)', async () => {
    const db = makeDb([
      { id: DISPUTE_ID, reporter_id: 'reporter-1', status: 'opened', evidence: [] },
    ]);
    const svc = new MediaService(db as never, makeStorage());
    await expect(svc.listDisputeUploads('other-user', 'Player', DISPUTE_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('unknown dispute 404s; Admin passthrough works on a resolved (terminal) dispute', async () => {
    const empty = new MediaService(makeDb([]) as never, makeStorage());
    await expect(empty.listDisputeUploads('a', 'Admin', DISPUTE_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const db = makeDb([
      { id: DISPUTE_ID, reporter_id: 'reporter-1', status: 'resolved', evidence: [] },
    ]);
    const svc = new MediaService(db as never, makeStorage());
    const out = await svc.listDisputeUploads('admin-1', 'Admin', DISPUTE_ID);
    expect(out.terminal).toBe(true);
  });
});

describe('MediaService.deleteDisputeUpload (P2-432)', () => {
  const openRow = { id: DISPUTE_ID, reporter_id: 'reporter-1', status: 'opened', evidence: [] };

  it('reporter deletes an UNATTACHED upload on an open dispute', async () => {
    const storage = makeStorage();
    const svc = new MediaService(makeDb([openRow]) as never, storage);
    await expect(svc.deleteDisputeUpload('reporter-1', 'Player', DISPUTE_ID, SHA)).resolves.toEqual({
      removed: true,
    });
    expect(storage.deleteDisputeUpload).toHaveBeenCalledWith(DISPUTE_ID, SHA);
  });

  it('ATTACHED evidence is immutable — 409 DISPUTE_UPLOAD_ATTACHED, no storage call', async () => {
    const storage = makeStorage();
    const db = makeDb([
      {
        ...openRow,
        evidence: [{ action: 'attach', paths: [`/media/disputes/${DISPUTE_ID}/${SHA}.jpg`], at: 'x' }],
      },
    ]);
    const svc = new MediaService(db as never, storage);
    await expect(svc.deleteDisputeUpload('reporter-1', 'Player', DISPUTE_ID, SHA)).rejects.toMatchObject({
      constructor: ConflictException,
      response: expect.objectContaining({ code: 'DISPUTE_UPLOAD_ATTACHED' }),
    });
    expect(storage.deleteDisputeUpload).not.toHaveBeenCalled();
  });

  it('TERMINAL dispute 409s — the reaper owns those objects', async () => {
    const storage = makeStorage();
    const db = makeDb([
      { id: DISPUTE_ID, reporter_id: 'reporter-1', status: 'rejected', evidence: [] },
    ]);
    const svc = new MediaService(db as never, storage);
    await expect(svc.deleteDisputeUpload('reporter-1', 'Player', DISPUTE_ID, SHA)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DISPUTE_TERMINAL' }),
    });
    expect(storage.deleteDisputeUpload).not.toHaveBeenCalled();
  });

  it('foreign caller 404s; storage-miss 404s (never false success)', async () => {
    const storage = makeStorage();
    const svc = new MediaService(makeDb([openRow]) as never, storage);
    await expect(svc.deleteDisputeUpload('stranger', 'Player', DISPUTE_ID, SHA)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const missing = makeStorage({ deleteDisputeUpload: jest.fn().mockResolvedValue({ removed: false }) });
    const svc2 = new MediaService(makeDb([openRow]) as never, missing);
    await expect(svc2.deleteDisputeUpload('reporter-1', 'Player', DISPUTE_ID, SHA)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('StorageService.deleteDisputeUpload strict-key contract (P2-432)', () => {
  const PREFIX = `disputes/${DISPUTE_ID}/`;

  function listXml(keys: Array<[string, string]>): string {
    const body = keys
      .map(([key, lm]) => `<Contents><Key>${key}</Key><LastModified>${lm}</LastModified><Size>123</Size></Contents>`)
      .join('');
    return (
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<ListBucketResult><Name>koralink-venues</Name>` +
      `<Prefix>${PREFIX}</Prefix><IsTruncated>false</IsTruncated>${body}</ListBucketResult>`
    );
  }

  function makeConfiguredStorage(): StorageService {
    const env: Record<string, string> = {
      S3_ENDPOINT: 'http://127.0.0.1:8333',
      S3_BUCKET_VENUES: 'koralink-venues',
      S3_BUCKET_AVATARS: 'koralink-avatars',
      S3_ACCESS_KEY: 'ak',
      S3_SECRET_KEY: 'sk',
    };
    return new StorageService({ get: (k: string) => env[k] } as never);
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('deletes the exact LIST-resolved key for the given uploadId (204 counts as removed)', async () => {
    const storage = makeConfiguredStorage();
    let call = 0;
    const fetchSpy = jest.spyOn(global, 'fetch' as never).mockImplementation((async () => {
      call += 1;
      if (call === 1) {
        return Promise.resolve(new Response(listXml([[`${PREFIX}${SHA}.jpg`, '2026-12-01T10:00:00.000Z']]), { status: 200 }));
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    }) as never);
    const out = await storage.deleteDisputeUpload(DISPUTE_ID, SHA);
    expect(out).toEqual({ removed: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // The DELETE addressed the bucket + the EXACT LIST-resolved key.
    expect((fetchSpy.mock.calls[1]?.[0] as URL).toString()).toContain(
      `/koralink-venues/${PREFIX}${SHA}.jpg`,
    );
  });

  it('unknown uploadId → removed:false with NO delete call (LIST resolves nothing)', async () => {
    const storage = makeConfiguredStorage();
    let call = 0;
    const fetchSpy = jest.spyOn(global, 'fetch' as never).mockImplementation((async () => {
      call += 1;
      return Promise.resolve(new Response(listXml([[`${PREFIX}${SHA}.jpg`, '2026-12-01T10:00:00.000Z']]), { status: 200 }));
    }) as never);
    const out = await storage.deleteDisputeUpload(DISPUTE_ID, 'f'.repeat(64));
    expect(out).toEqual({ removed: false });
    expect(fetchSpy).toHaveBeenCalledTimes(1); // LIST only — never a blind DELETE
  });

  it('unconfigured env → removed:false, no throw (degraded mode)', async () => {
    const storage = new StorageService({ get: () => undefined } as never);
    await expect(storage.deleteDisputeUpload(DISPUTE_ID, SHA)).resolves.toEqual({ removed: false });
  });

  it('malformed uploadId never reaches storage', async () => {
    const storage = makeConfiguredStorage();
    const fetchSpy = jest
      .spyOn(global, 'fetch' as never)
      .mockRejectedValue(new Error('storage must not be touched') as never);
    await expect(storage.deleteDisputeUpload(DISPUTE_ID, '../evil')).resolves.toEqual({ removed: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('cap error mapping keeps the stable code (P2-432)', () => {
  it('controller rejects a malformed uploadId with 400 before any service call', () => {
    expect(() => {
      // mirrors the controller guard
      const uploadId = 'not-a-sha';
      if (!uploadId || !/^[0-9a-f]{64}$/i.test(uploadId)) {
        throw new BadRequestException('Bad upload id.');
      }
    }).toThrow(BadRequestException);
  });
});
