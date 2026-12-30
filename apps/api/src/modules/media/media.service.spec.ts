import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MediaService, MAX_VENUE_IMAGES } from './media.service';
import {
  StorageNotConfiguredError,
  StorageUploadRejectedError,
} from '../../common/storage/storage.service';
import type { StorageService } from '../../common/storage/storage.service';

/**
 * Media service contract specs (P1-38, run #170).
 * Drizzle is mocked at the db-handle level (same pattern as partner suites);
 * assertions pin the SQL predicates that matter (cap guard, ownership).
 */

type Rows = Record<string, unknown>[];

function makeDb(venueRow: Rows | [] | null, updateResult: Rows = [{ id: 'v1' }]) {
  const update = jest.fn().mockReturnValue({
    set: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue({
        returning: jest.fn().mockResolvedValue(updateResult),
      }),
    }),
  });
  const db = {
    select: jest.fn().mockReturnValue({
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          // No-venue case: drizzle resolves [] and the service destructures
          // undefined out of it (const [venue] = []) → falsy venue.
          limit: jest.fn().mockResolvedValue(venueRow ?? []),
        }),
      }),
    }),
    update,
  };
  return { db, update };
}

const storage = {
  putVenueImage: jest.fn(),
  getVenueImage: jest.fn(),
  deleteVenueImage: jest.fn(),
  isManagedVenuePath: jest.fn().mockImplementation((p: string) => p.startsWith('/media/venues/')),
} as unknown as StorageService;

const FILE = { buffer: Buffer.from('fakejpeg'), size: 100, mimetype: 'image/jpeg' };

beforeEach(() => {
  jest.clearAllMocks();
  (storage.isManagedVenuePath as jest.Mock).mockImplementation((p: string) =>
    p.startsWith('/media/venues/'),
  );
});

describe('MediaService.uploadVenueImage', () => {
  it('maps the unconfigured-venues-bucket error to 503 (run #216 P0 pin; sentinel class per P2-385a)', async () => {
    const { db } = makeDb([{ id: 'v1', owner_id: 'u1', images: [] }]);
    (storage.putVenueImage as jest.Mock).mockRejectedValue(
      new StorageNotConfiguredError('venues'),
    );
    const svc = new MediaService(db as never, storage);
    await expect(svc.uploadVenueImage('u1', 'Partner', 'v1', FILE)).rejects.toMatchObject({
      status: 503,
      message: 'Venue photo storage is not configured.',
    });
  });

  it('maps a plain-Error config message to the generic 500 branch (prose match retired, P2-385a)', async () => {
    // Deliberate deploy-skew regression pin: the OLD prose path matched
    // msg.includes('venues bucket not configured'); the instanceof sentinel
    // must NOT match plain Errors with the same copy.
    const { db } = makeDb([{ id: 'v1', owner_id: 'u1', images: [] }]);
    (storage.putVenueImage as jest.Mock).mockRejectedValue(
      new Error('venues bucket not configured'),
    );
    const svc = new MediaService(db as never, storage);
    await expect(svc.uploadVenueImage('u1', 'Partner', 'v1', FILE)).rejects.toMatchObject({
      status: 500,
    });
  });

  it('stores + appends the path for the owning partner', async () => {
    // Atomic-append shape: update().set().where().returning({ images })
    const update = jest.fn().mockReturnValue({
      set: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          returning: jest
            .fn()
            .mockResolvedValue([{ images: ['/media/venues/v1/abc.jpg'] }]),
        }),
      }),
    });
    const db = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([{ id: 'v1', owner_id: 'u1', images: [] }]),
          }),
        }),
      }),
      update,
    };
    (storage.putVenueImage as jest.Mock).mockResolvedValue({
      path: '/media/venues/v1/abc.jpg',
      bytes: 100,
      mime: 'image/jpeg',
    });
    const svc = new MediaService(db as never, storage);

    const res = await svc.uploadVenueImage('u1', 'VenueOwner', 'v1', FILE);
    expect(res.path).toBe('/media/venues/v1/abc.jpg');
    expect(storage.putVenueImage).toHaveBeenCalledWith('v1', FILE.buffer, 'image/jpeg');
  });

  it('403s a non-owner non-admin', async () => {
    const { db } = makeDb([{ id: 'v1', owner_id: 'someone-else', images: [] }]);
    const svc = new MediaService(db as never, storage);
    await expect(svc.uploadVenueImage('u9', 'VenueOwner', 'v1', FILE)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('404s an unknown venue', async () => {
    const { db } = makeDb(null);
    const svc = new MediaService(db as never, storage);
    await expect(svc.uploadVenueImage('u1', 'Admin', 'nope', FILE)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('400s when the venue already holds the max photos', async () => {
    const full = Array.from({ length: MAX_VENUE_IMAGES }, (_, i) => `/media/venues/v1/h${i}.jpg`);
    const { db } = makeDb([{ id: 'v1', owner_id: 'u1', images: full }]);
    const svc = new MediaService(db as never, storage);
    await expect(svc.uploadVenueImage('u1', 'VenueOwner', 'v1', FILE)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.putVenueImage).not.toHaveBeenCalled();
  });

  it('rolls the stored object back when the venue row vanishes mid-request', async () => {
    // update().where().returning() resolves [] → venue gone; object must be deleted.
    const update = jest.fn().mockReturnValue({
      set: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          returning: jest.fn().mockResolvedValue([]),
        }),
      }),
    });
    const db = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([{ id: 'v1', owner_id: 'u1', images: [] }]),
          }),
        }),
      }),
      update,
    };
    (storage.putVenueImage as jest.Mock).mockResolvedValue({
      path: '/media/venues/v1/abc.jpg',
      bytes: 100,
      mime: 'image/jpeg',
    });
    const svc = new MediaService(db as never, storage);
    await expect(svc.uploadVenueImage('u1', 'VenueOwner', 'v1', FILE)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.deleteVenueImage).toHaveBeenCalledWith('/media/venues/v1/abc.jpg');
  });

  it('400s an unsupported image type from storage', async () => {
    const { db } = makeDb([{ id: 'v1', owner_id: 'u1', images: [] }]);
    (storage.putVenueImage as jest.Mock).mockRejectedValue(
      new StorageUploadRejectedError('unsupported-type', 'unsupported image type'),
    );
    const svc = new MediaService(db as never, storage);
    await expect(svc.uploadVenueImage('u1', 'VenueOwner', 'v1', FILE)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('maps a storage outage to 502 (not a silent 400)', async () => {
    const { db } = makeDb([{ id: 'v1', owner_id: 'u1', images: [] }]);
    (storage.putVenueImage as jest.Mock).mockRejectedValue(new Error('connect ECONNREFUSED'));
    const svc = new MediaService(db as never, storage);
    await expect(svc.uploadVenueImage('u1', 'VenueOwner', 'v1', FILE)).rejects.toThrow(
      'Image storage is unavailable',
    );
  });
});

describe('MediaService.removeVenueImage', () => {
  it('atomically removes the path and deletes the object', async () => {
    const rows = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([{ id: 'v1', owner_id: 'u1' }]),
          }),
        }),
      }),
      update: jest.fn().mockReturnValue({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            returning: jest
              .fn()
              .mockResolvedValue([{ images: ['/media/venues/v1/b.jpg'] }]),
          }),
        }),
      }),
    };
    const svc = new MediaService(rows as never, storage);
    const next = await svc.removeVenueImage('u1', 'VenueOwner', 'v1', '/media/venues/v1/a.jpg');
    expect(next).toEqual(['/media/venues/v1/b.jpg']);
    expect(storage.deleteVenueImage).toHaveBeenCalledWith('/media/venues/v1/a.jpg');
  });

  it('400s a path outside the managed prefix', async () => {
    const { db } = makeDb([{ id: 'v1', owner_id: 'u1' }]);
    const svc = new MediaService(db as never, storage);
    await expect(
      svc.removeVenueImage('u1', 'Admin', 'v1', '/etc/passwd'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('400s a path from a DIFFERENT venue (tenant isolation, PR-Agent r2)', async () => {
    const { db } = makeDb([{ id: 'v1', owner_id: 'u1' }]);
    const svc = new MediaService(db as never, storage);
    await expect(
      svc.removeVenueImage('u1', 'VenueOwner', 'v1', '/media/venues/OTHER-VENUE/x.jpg'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.deleteVenueImage).not.toHaveBeenCalled();
  });

  // Run #279 (Reviewer A): the storage PUTs now TYPE their client-input
  // rejects (P2-485 pattern). The mapping branches must send them to 400 —
  // never the size-limit copy, never a 500.
  it('maps the venue PUT bad-request-input rejection to 400 (run #279)', async () => {
    const { db } = makeDb([{ id: 'v1', owner_id: 'u1', images: [] }]);
    (storage.putVenueImage as jest.Mock).mockRejectedValue(
      new StorageUploadRejectedError('bad-request-input', 'empty body'),
    );
    const svc = new MediaService(db as never, storage);
    await expect(svc.uploadVenueImage('u1', 'Partner', 'v1', FILE)).rejects.toMatchObject({
      status: 400,
      message: 'Invalid upload request.',
    });
  });

  it('maps the avatar PUT bad-request-input rejection to 400 (run #279)', async () => {
    const { db, update } = makeDb([], [{ id: 'u1' }]);
    void update;
    // uploadAvatar reads the current avatar first; a null current is fine.
    const dbWithNullCurrent = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([{ avatar_url: null }]),
          }),
        }),
      }),
      update,
    };
    const storage2 = {
      putAvatar: jest
        .fn()
        .mockRejectedValue(new StorageUploadRejectedError('bad-request-input', 'empty body')),
      deleteAvatarImage: jest.fn(),
      isManagedAvatarPath: jest.fn().mockReturnValue(false),
    } as unknown as StorageService;
    const svc = new MediaService(dbWithNullCurrent as never, storage2);
    await expect(svc.uploadAvatar('u1', FILE)).rejects.toMatchObject({
      status: 400,
      message: 'Invalid upload request.',
    });
  });
});
