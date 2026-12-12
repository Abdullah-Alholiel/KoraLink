import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AdminVenuesService as VenuesService } from './venues.service';
import type { UpdateVenueAdminDto } from './dto/update-venue-admin.dto';

/**
 * P2-448 (run #257): admin venue map-pin coordinates.
 *
 * Contract (docs/plans/run257-venue-coords/01-program-design.md):
 *  - lat+lng numbers TOGETHER set venues.location via a PostGIS WKT point;
 *  - lat=null + lng=null TOGETHER clear the pin (updates.location = null);
 *  - a half pair (one defined, one not) is a 400 — never a silent partial write;
 *  - out-of-range numbers are rejected at the service too (belt-and-braces —
 *    the DTO decorators gate the HTTP path, direct service calls defend here);
 *  - the guarded-update 404 (P2-202) and audit/broadcast behavior are unchanged.
 */

function makeDb(returningRows: Array<{ id: string }>) {
  let setArg: Record<string, unknown> | undefined;
  const returning = jest.fn().mockResolvedValue(returningRows);
  const set = jest.fn((arg: Record<string, unknown>) => {
    setArg = arg;
    return { where: () => ({ returning }) };
  });
  return {
    db: {
      update: () => ({ set }),
    } as never,
    returning,
    set,
    getSetArg: () => setArg,
  };
}

function makeSvc(db: ReturnType<typeof makeDb>['db']) {
  const audit = { log: jest.fn() };
  const realtime = { broadcastOps: jest.fn() };
  const svc = new VenuesService(db, audit as never, realtime as never, {} as never);
  jest.spyOn(svc, 'findOne' as never).mockResolvedValue({ id: 'v-1', name: 'V' } as never);
  return { svc, audit, realtime };
}

describe('P2-448: admin venue coords (run #257)', () => {
  it('lat+lng numbers set venues.location through a WKT point (sql fragment in .set)', async () => {
    const db = makeDb([{ id: 'v-1' }]);
    const { svc, audit, realtime } = makeSvc(db.db);

    const out = await svc.update(
      'v-1',
      { lat: 24.7136, lng: 46.6753 } as UpdateVenueAdminDto,
      'admin-1',
      '10.0.0.1',
    );

    expect(out).toEqual({ id: 'v-1', name: 'V' });
    const setArg = db.getSetArg();
    expect(setArg).toBeDefined();
    // The location write is a drizzle SQL fragment (ST_SetSRID/ST_MakePoint
    // WKT), not a plain string and not a cleared value.
    expect(setArg!.location).toBeDefined();
    expect(setArg!.location).not.toBeNull();
    expect((setArg!.location as { constructor?: { name?: string } }).constructor?.name).toBe('SQL');
    // PR-Agent r1 (PR #353) insurance pin: the coords fields must NEVER leak
    // into .set() as column keys (venues has no lat/lng columns — a leak
    // would 500 with 42703). The update loop only ever copies closed_day_*.
    expect(setArg!.lat).toBeUndefined();
    expect(setArg!.lng).toBeUndefined();
    // withTimestamp still stamps the row.
    expect(setArg!.updated_at).toBeInstanceOf(Date);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(realtime.broadcastOps).toHaveBeenCalledWith('venues');
  });

  it('lat=null + lng=null clears the pin (updates.location = null)', async () => {
    const db = makeDb([{ id: 'v-1' }]);
    const { svc } = makeSvc(db.db);

    await svc.update('v-1', { lat: null, lng: null } as UpdateVenueAdminDto, 'admin-1');

    const setArg = db.getSetArg();
    expect(setArg!.location).toBeNull();
  });

  it.each([
    ['lat only', { lat: 24.7 }],
    ['lng only', { lng: 46.6 }],
    ['lat null + lng number (mixed)', { lat: null, lng: 46.6 }],
    ['lat number + lng null (mixed)', { lat: 24.7, lng: null }],
  ] as Array<[string, UpdateVenueAdminDto]>)('%s → 400, no write', async (_name, dto) => {
    const db = makeDb([{ id: 'v-1' }]);
    const { svc } = makeSvc(db.db);

    await expect(svc.update('v-1', dto, 'admin-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(db.set).not.toHaveBeenCalled();
    expect(db.returning).not.toHaveBeenCalled();
  });

  it('out-of-range numbers → 400 (service-level belt-and-braces)', async () => {
    const db = makeDb([{ id: 'v-1' }]);
    const { svc } = makeSvc(db.db);

    await expect(
      svc.update('v-1', { lat: 91, lng: 46.6 } as UpdateVenueAdminDto, 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.update('v-1', { lat: 24.7, lng: 181 } as UpdateVenueAdminDto, 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.set).not.toHaveBeenCalled();
  });

  it('no coords fields → coords branch inert (existing behavior untouched)', async () => {
    const db = makeDb([{ id: 'v-1' }]);
    const { svc } = makeSvc(db.db);

    await svc.update('v-1', { name: 'Renamed' } as UpdateVenueAdminDto, 'admin-1');

    const setArg = db.getSetArg();
    expect(setArg!.location).toBeUndefined();
    expect(setArg!.name).toBe('Renamed');
  });

  it('0-row UPDATE still → 404 (P2-202 guard preserved with coords present)', async () => {
    const db = makeDb([]);
    const audit = { log: jest.fn() };
    const svc = new VenuesService(db.db, audit as never, { broadcastOps: jest.fn() } as never, {} as never);
    jest.spyOn(svc, 'findOne' as never).mockResolvedValue({ id: 'v-gone' } as never);

    await expect(
      svc.update('v-gone', { lat: 24.7, lng: 46.6 } as UpdateVenueAdminDto, 'admin-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.log).not.toHaveBeenCalled();
  });
});

describe('P2-448: admin list coords surface', () => {
  it('coords=missing adds an additive v.location IS NULL predicate', () => {
    const audit = { log: jest.fn() };
    const svc = new VenuesService({} as never, audit as never, { broadcastOps: jest.fn() } as never, {} as never);
    const buildWhere = (
      svc as unknown as { buildWhere(dto: Record<string, unknown>): unknown }
    ).buildWhere.bind(svc);

    const filtered = JSON.stringify(buildWhere({ coords: 'missing' }));
    expect(filtered).toContain('location IS NULL');

    const unfiltered = JSON.stringify(buildWhere({}));
    expect(unfiltered).not.toContain('location IS NULL');
  });
});
