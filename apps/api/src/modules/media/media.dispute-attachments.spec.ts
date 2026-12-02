import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  MAX_DISPUTE_BYTES,
  StorageNotConfiguredError,
  StorageService,
} from '../../common/storage/storage.service';
import { CreateDisputeDto } from '../matches/dto/create-dispute.dto';
import { MatchesService } from '../matches/matches.service';
import { disputes, matches, match_players } from '../../database/schema';

/**
 * Run #244 — dispute evidence attachments: storage path pinning + DTO/service
 * validation of evidencePaths (foreign path 400, >3 paths 400).
 */

const DISPUTE_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_DISPUTE_ID = '99999999-2222-4333-8444-555555555555';
const SHA = 'a'.repeat(64);
const GOOD = `/media/disputes/${DISPUTE_ID}/${SHA}.jpg`;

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

describe('StorageService dispute paths (run #244)', () => {
  const storage = makeStorage();

  it('accepts the canonical managed dispute path', () => {
    expect(storage.isManagedDisputePath(GOOD)).toBe(true);
    expect(storage.isManagedDisputePath(`/media/disputes/${DISPUTE_ID}/${SHA}.png`)).toBe(true);
    expect(storage.isManagedDisputePath(`/media/disputes/${DISPUTE_ID}/${SHA}.webp`)).toBe(true);
  });

  it.each([
    ['venue photo', `/media/venues/${DISPUTE_ID}/${SHA}.jpg`],
    ['avatar', `/media/avatars/${DISPUTE_ID}/${SHA}.jpg`],
    ['traversal', `/media/disputes/${DISPUTE_ID}/../venues/${SHA}.jpg`],
    ['traversal into venues', `/media/disputes/../venues/${DISPUTE_ID}/${SHA}.jpg`],
    ['external url', `https://evil.example/media/disputes/${DISPUTE_ID}/${SHA}.jpg`],
    ['non-uuid dispute', `/media/disputes/not-a-uuid/${SHA}.jpg`],
    ['nested dir', `/media/disputes/${DISPUTE_ID}/x/${SHA}.jpg`],
    ['bad extension', `/media/disputes/${DISPUTE_ID}/${SHA}.svg`],
    ['no extension', `/media/disputes/${DISPUTE_ID}/${SHA}`],
    ['missing prefix', `disputes/${DISPUTE_ID}/${SHA}.jpg`],
  ])('rejects %s', (_label, path) => {
    expect(storage.isManagedDisputePath(path)).toBe(false);
  });

  it('resolves /media/disputes/* to the venues bucket under the disputes/ key', () => {
    expect(storage.resolveManagedObject(GOOD)).toEqual({
      bucket: 'koralink-venues',
      key: `disputes/${DISPUTE_ID}/${SHA}.jpg`,
      surface: 'disputes',
    });
  });

  it('keeps prefixes isolated: venue/avatar paths never resolve to the disputes surface', () => {
    expect(storage.resolveManagedObject(`/media/venues/v1/${SHA}.jpg`)?.surface).toBe('venues');
    expect(storage.resolveManagedObject(`/media/avatars/u1/${SHA}.jpg`)?.surface).toBe('avatars');
    expect(storage.resolveManagedObject('/media/other/x.jpg')).toBeNull();
  });

  it('getDisputeAttachment / deleteDisputeAttachment refuse non-dispute prefixes without any storage call', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch' as never);
    await expect(storage.getDisputeAttachment(`/media/venues/v1/${SHA}.jpg`)).resolves.toBeNull();
    await expect(storage.getDisputeAttachment(`/media/avatars/u1/${SHA}.jpg`)).resolves.toBeNull();
    await storage.deleteDisputeAttachment(`/media/venues/v1/${SHA}.jpg`);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('putDisputeAttachment throws StorageNotConfiguredError when env is absent', async () => {
    const unconfigured = makeStorage(false);
    await expect(
      unconfigured.putDisputeAttachment(DISPUTE_ID, Buffer.from('x'), 'image/jpeg'),
    ).rejects.toBeInstanceOf(StorageNotConfiguredError);
  });

  it('putDisputeAttachment enforces the 3 MB cap and magic-byte sniffing', async () => {
    const tooBig = Buffer.alloc(MAX_DISPUTE_BYTES + 1, 0xff);
    await expect(storage.putDisputeAttachment(DISPUTE_ID, tooBig, 'image/jpeg')).rejects.toThrow('file too large');
    const notImage = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await expect(storage.putDisputeAttachment(DISPUTE_ID, notImage, 'image/jpeg')).rejects.toThrow(
      'unsupported image type',
    );
    expect(MAX_DISPUTE_BYTES).toBe(3 * 1024 * 1024);
  });

  it('putDisputeAttachment stores under disputes/<disputeId>/ in the venues bucket', async () => {
    const urls: string[] = [];
    const fetchSpy = jest
      .spyOn(global, 'fetch' as never)
      .mockImplementation((async (url: URL) => {
        urls.push(url.toString());
        return new Response('', { status: 200 });
      }) as never);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3]);
    const stored = await storage.putDisputeAttachment(DISPUTE_ID, png, undefined);
    expect(stored.path).toMatch(new RegExp(`^/media/disputes/${DISPUTE_ID}/[0-9a-f]{64}\\.png$`));
    expect(storage.isManagedDisputePath(stored.path)).toBe(true);
    // P2-428 (run #247): the per-dispute object cap LISTs the prefix BEFORE
    // the PUT — the first call is the list, the PUT follows under the cap.
    expect(urls[0]).toContain('list-type=2');
    expect(urls.some((u) => u.includes(`/koralink-venues/disputes/${DISPUTE_ID}/`))).toBe(true);
    fetchSpy.mockRestore();
  });
});

describe('CreateDisputeDto.evidencePaths validation (run #244)', () => {
  async function errorsFor(body: Record<string, unknown>) {
    const dto = plainToInstance(CreateDisputeDto, body);
    return validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  }

  it('accepts no paths (old shape) and up to 3 managed paths', async () => {
    expect(await errorsFor({ type: 'other', reason: 'x' })).toHaveLength(0);
    expect(
      await errorsFor({
        type: 'pitch_condition',
        evidencePaths: [GOOD, GOOD.replace('.jpg', '.png'), GOOD.replace('.jpg', '.webp')],
      }),
    ).toHaveLength(0);
  });

  it('rejects a foreign path (venue photo / external URL / traversal)', async () => {
    for (const bad of [
      `/media/venues/${DISPUTE_ID}/${SHA}.jpg`,
      'https://evil.example/x.jpg',
      `/media/disputes/${DISPUTE_ID}/../../venues/x.jpg`,
    ]) {
      const errs = await errorsFor({ type: 'other', evidencePaths: [bad] });
      expect(errs.map((e) => e.property)).toContain('evidencePaths');
    }
  });

  it('rejects more than 3 paths', async () => {
    const errs = await errorsFor({
      type: 'other',
      evidencePaths: [GOOD, GOOD, GOOD, GOOD],
    });
    expect(errs.map((e) => e.property)).toContain('evidencePaths');
  });

  it('rejects a non-array / non-string entries', async () => {
    expect((await errorsFor({ evidencePaths: GOOD })).map((e) => e.property)).toContain('evidencePaths');
    expect((await errorsFor({ evidencePaths: [42] })).map((e) => e.property)).toContain('evidencePaths');
  });
});

describe('MatchesService.createDispute evidencePaths (run #244)', () => {
  const USER = 'user-1';
  const MATCH_ID = 'match-1';

  function makeService(opts: { ownedDisputeIds?: string[]; existing?: unknown[]; inserted?: unknown[] }) {
    const writes: string[] = [];
    const insertValues: unknown[] = [];
    const updateSets: Record<string, unknown>[] = [];
    let disputeSelects = 0;
    const db: any = {
      select: () => ({
        from: (table: unknown) => {
          const chain: any = { where: () => chain, limit: () => chain, for: () => chain };
          chain.then = (resolve: (v: unknown) => void) => {
            if (table === matches) resolve([{ id: MATCH_ID, host_id: 'host-1' }]);
            else if (table === match_players) resolve([{ id: 'mp-1', no_show: false }]);
            else if (table === disputes) {
              disputeSelects += 1;
              // First disputes read = ownership check of the evidence paths.
              if (disputeSelects === 1 && opts.ownedDisputeIds) {
                resolve(opts.ownedDisputeIds.map((id) => ({ id })));
              } else {
                resolve(opts.existing ?? []);
              }
            } else resolve([]);
          };
          return chain;
        },
      }),
      insert: () => {
        writes.push('insert');
        return {
          values: (v: unknown) => {
            insertValues.push(v);
            return { onConflictDoNothing: () => ({ returning: async () => opts.inserted ?? [] }) };
          },
        };
      },
      update: () => {
        writes.push('update');
        return {
          set: (s: Record<string, unknown>) => {
            updateSets.push(s);
            return { where: () => ({ returning: async () => [{ ...(opts.existing?.[0] as object), ...s }] }) };
          },
        };
      },
      transaction: async (cb: (tx: unknown) => Promise<unknown>) => cb(db),
    };
    const service = new MatchesService(
      db as never,
      {} as never,
      { broadcastRosterUpdate: () => {} } as never,
      {} as never,
      { record: async () => {} } as never,
      { getNumber: async () => 0 } as never,
      { broadcastOps: () => {} } as never,
      { promoteNextInTx: async () => null } as never,
    );
    return { service, writes, insertValues, updateSets };
  }

  const row = (over: Record<string, unknown> = {}) => ({
    id: DISPUTE_ID,
    match_id: MATCH_ID,
    type: 'pitch_condition',
    status: 'opened',
    decision: null,
    evidence: [{ reason: 'muddy', at: '2026-11-30T00:00:00.000Z' }],
    created_at: new Date(),
    updated_at: new Date(),
    ...over,
  });

  it('400s a path citing a dispute on ANOTHER match before any write', async () => {
    const { service, writes } = makeService({ ownedDisputeIds: [] });
    await expect(
      service.createDispute(USER, MATCH_ID, {
        type: 'pitch_condition',
        evidencePaths: [`/media/disputes/${OTHER_DISPUTE_ID}/${SHA}.jpg`],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(writes).toEqual([]);
  });

  it('400s a foreign path at the service layer too (non-HTTP callers)', async () => {
    const { service, writes } = makeService({});
    await expect(
      service.createDispute(USER, MATCH_ID, {
        type: 'other',
        evidencePaths: [`/media/venues/${DISPUTE_ID}/${SHA}.jpg`],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(writes).toEqual([]);
  });

  it('400s more than 3 paths at the service layer', async () => {
    const { service, writes } = makeService({ ownedDisputeIds: [DISPUTE_ID] });
    await expect(
      service.createDispute(USER, MATCH_ID, {
        type: 'other',
        evidencePaths: ['a', 'b', 'c', 'd'].map((n) => `/media/disputes/${DISPUTE_ID}/${n}.jpg`),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(writes).toEqual([]);
  });

  it('attachments-only call on an existing dispute appends exactly ONE attach entry (no fabricated appeal)', async () => {
    const { service, updateSets } = makeService({ ownedDisputeIds: [DISPUTE_ID], existing: [row()] });
    const result = await service.createDispute(USER, MATCH_ID, {
      type: 'pitch_condition',
      evidencePaths: [GOOD],
    });
    expect(updateSets).toHaveLength(1);
    const evidence = updateSets[0].evidence as Record<string, unknown>[];
    expect(evidence).toHaveLength(2);
    expect(evidence[1]).toEqual({ action: 'attach', paths: [GOOD], at: expect.any(String) });
    expect(result.has_appealed).toBe(false);
    expect(result.evidence_count).toBe(2);
  });

  it('fresh insert carries the attach entry alongside the reason entry', async () => {
    const { service, insertValues } = makeService({
      ownedDisputeIds: [DISPUTE_ID],
      inserted: [row({ evidence: [] })],
    });
    await service.createDispute(USER, MATCH_ID, {
      type: 'pitch_condition',
      reason: 'muddy',
      evidencePaths: [GOOD],
    });
    const values = insertValues[0] as { evidence: Record<string, unknown>[] };
    expect(values.evidence).toEqual([
      { reason: 'muddy', at: expect.any(String) },
      { action: 'attach', paths: [GOOD], at: expect.any(String) },
    ]);
  });

  it('no evidencePaths keeps the old evidence shape exactly', async () => {
    const { service, insertValues } = makeService({ inserted: [row({ evidence: [] })] });
    await service.createDispute(USER, MATCH_ID, { type: 'other', reason: 'x' });
    expect((insertValues[0] as { evidence: unknown[] }).evidence).toEqual([
      { reason: 'x', at: expect.any(String) },
    ]);
  });
});

describe('party-scoped serve (PR-Agent r7 + run #244 live-E2E regression pin)', () => {
  const { MediaService } = require('./media.service');
  const { disputes, match_players } = require('../../database/schema');
  const UUID = '11111111-2222-3333-4444-555555555555';
  const KEY = `disputes/${UUID}/abc.png`;
  const PATH = `/media/${KEY}`;

  function makeSvc(tableRows: { disputes?: unknown[]; players?: unknown[] }) {
    const storage = {
      isManagedDisputePath: (p: string) =>
        /^\/media\/disputes\/[0-9a-f-]{36}\/[A-Za-z0-9_-]+\.(jpg|png|webp)$/i.test(p),
      getDisputeAttachment: async () => ({ body: Buffer.from('x'), contentType: 'image/png', length: 1 }),
    };
    const db: any = {
      select: () => ({
        from: (table: unknown) => {
          const chain: any = {
            where: () => chain,
            limit: async () =>
              table === disputes
                ? tableRows.disputes ?? []
                : table === match_players
                  ? tableRows.players ?? []
                  : [],
          };
          return chain;
        },
      }),
    };
    return new MediaService(db, storage);
  }

  it('disputeId is parsed from segment [3] — roster member CAN read their match evidence (was [2] → 404 for everyone)', async () => {
    const svc = makeSvc({ disputes: [{ id: UUID, match_id: 'm-1' }], players: [{ id: 'mp-1' }] });
    const out = await (svc as any).serveDisputeAttachmentForActor('user-9', 'Player', KEY);
    expect(out).not.toBeNull();
    expect((out as { body: Buffer }).body.toString()).toBe('x');
  });

  it('a non-roster caller gets null (uniform 404 upstream, existence never revealed)', async () => {
    const svc = makeSvc({ disputes: [{ id: UUID, match_id: 'm-1' }], players: [] });
    const out = await (svc as any).serveDisputeAttachmentForActor('user-9', 'Player', KEY);
    expect(out).toBeNull();
  });

  it('an unknown dispute id gets null', async () => {
    const svc = makeSvc({ disputes: [], players: [] });
    const out = await (svc as any).serveDisputeAttachmentForActor('user-9', 'Player', KEY);
    expect(out).toBeNull();
  });

  it('Admin skips the roster check entirely', async () => {
    const svc = makeSvc({}); // no rows anywhere — admin path never queries
    const out = await (svc as any).serveDisputeAttachmentForActor('admin-1', 'Admin', KEY);
    expect(out).not.toBeNull();
  });

  it('isManagedDisputePath rejects the path → null without any query', async () => {
    const svc = makeSvc({ disputes: [{ id: UUID, match_id: 'm-1' }], players: [{ id: 'mp-1' }] });
    const out = await (svc as any).serveDisputeAttachmentForActor('user-9', 'Player', '../../etc/passwd');
    expect(out).toBeNull();
  });
});
