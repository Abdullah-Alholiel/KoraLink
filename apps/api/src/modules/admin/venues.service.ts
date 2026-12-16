import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { SQL, and, eq, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../database/schema';
import { venues, venue_verifications, users } from '../../database/schema';
import { withTimestamp } from '../../common/utils/timestamp';
import { escapeLikePattern } from '../../common/utils/escape-like';
import { ListVenuesDto } from './dto/list-venues.dto';
import { VenueDecisionDto } from './dto/venue-decision.dto';
import { TransferVenueDto } from './dto/transfer-venue.dto';
import { UpdateVenueAdminDto } from './dto/update-venue-admin.dto';
import { AuditService } from './audit.service';
import { RealtimeService } from '../gateway/realtime.service';
import { ActivitiesService } from '../activities/activities.service';

type DB = PostgresJsDatabase<typeof schema>;

@Injectable()
export class AdminVenuesService {
  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    private readonly activities: ActivitiesService,
  ) {}

  private buildWhere(dto: ListVenuesDto): SQL {
    const conds: SQL[] = [];

    if (dto.search) {
      const q = '%' + escapeLikePattern(dto.search.trim()) + '%';
      conds.push(sql`(v.name ILIKE ${q} ESCAPE '\\' OR v.city ILIKE ${q} ESCAPE '\\' OR u.full_name ILIKE ${q} ESCAPE '\\')`);
    }
    if (dto.city) {
      conds.push(sql`v.city ILIKE ${'%' + escapeLikePattern(dto.city) + '%'} ESCAPE '\\'`);
    }
    if (dto.status === 'approved') {
      conds.push(sql`v.is_approved = true`);
    } else if (dto.status === 'pending') {
      conds.push(sql`v.is_approved = false AND COALESCE(vv.status::text, 'pending') = 'pending'`);
    } else if (dto.status === 'rejected') {
      conds.push(sql`COALESCE(vv.status::text, 'pending') = 'rejected'`);
    }
    // P2-448 (run #257): missing-coordinates filter — venues whose pin was
    // never set (admin/partner create paths pre-date coords) are invisible to
    // every geo query; this surfaces them. Additive AND — never short-circuits
    // the status predicate.
    if (dto.coords === 'missing') {
      conds.push(sql`v.location IS NULL`);
    }

    return conds.length ? sql`WHERE ${and(...conds)}` : sql``;
  }

  async list(dto: ListVenuesDto) {
    const page = dto.page ?? 1;
    const perPage = dto.perPage ?? 20;
    const where = this.buildWhere(dto);

    const rows = (await this.db.execute(sql`
      SELECT
        v.id, v.name, v.city, v.address, v.is_approved, v.is_koralink_partner,
        v.rating_avg, v.rating_count, v.created_at, v.images,
        u.id AS owner_id, COALESCE(u.full_name, '') AS owner_name,
        COUNT(p.id)::int AS pitch_count,
        COALESCE(vv.status::text, 'pending') AS verification_status,
        ST_Y(v.location::geometry) AS lat,
        ST_X(v.location::geometry) AS lng
      FROM venues v
      LEFT JOIN users u ON u.id = v.owner_id
      LEFT JOIN pitches p ON p.venue_id = v.id
      LEFT JOIN venue_verifications vv ON vv.venue_id = v.id
      ${where}
      GROUP BY v.id, u.id, vv.status
      ORDER BY v.created_at DESC
      LIMIT ${perPage} OFFSET ${(page - 1) * perPage}
    `)) as unknown as Array<Record<string, unknown>>;

    const countRows = (await this.db.execute(sql`
      SELECT COUNT(DISTINCT v.id)::int AS c
      FROM venues v
      LEFT JOIN users u ON u.id = v.owner_id
      LEFT JOIN venue_verifications vv ON vv.venue_id = v.id
      ${where}
    `)) as unknown as Array<{ c: number }>;

    return { venues: rows, total: countRows[0]?.c ?? 0, page, perPage };
  }

  async findOne(id: string) {
    const venue = await this.db.query.venues.findFirst({
      where: eq(venues.id, id),
      with: {
        owner: { columns: { id: true, full_name: true, handle: true, phone: true, avatar_url: true } },
        pitches: true,
      },
    });

    if (!venue) {
      throw new NotFoundException('Venue not found.');
    }

    const verification = await this.db.query.venue_verifications.findFirst({
      where: eq(venue_verifications.venue_id, id),
    });

    // P2-448 (run #257): derived map pin for the console. The raw geography
    // column round-trips as driver data (not lat/lng numbers), so the pin is
    // read through the same ST_Y/ST_X projection the list uses. NULL when
    // never set.
    const coords = (await this.db.execute(
      sql`SELECT ST_Y(v.location::geometry) AS lat, ST_X(v.location::geometry) AS lng FROM venues v WHERE v.id = ${id}`,
    )) as unknown as Array<{ lat: number | null; lng: number | null }>;

    return {
      ...venue,
      lat: coords[0]?.lat ?? null,
      lng: coords[0]?.lng ?? null,
      verification: verification ?? null,
    };
  }

  async getVerification(id: string) {
    const verification = await this.db.query.venue_verifications.findFirst({
      where: eq(venue_verifications.venue_id, id),
    });
    if (!verification) {
      throw new NotFoundException('No verification submission for this venue.');
    }
    return verification;
  }

  async decide(id: string, dto: VenueDecisionDto, adminId: string, ip?: string) {
    const before = await this.findOne(id);

    await this.db.transaction(async (tx) => {
      // P2-49 (run #34): only a PENDING verification can be decided. The
      // guard lives INSIDE the tx on the verification UPDATE — a concurrent
      // decision (or a partner resubmission) races here and the loser gets a
      // clean 409 instead of silently overwriting the other decision.
      // Note the verification UPDATE goes FIRST: it carries the guard, so a
      // raced withdraw-as-decided can never flip the venue's approval flag.
      const decided = await tx
        .update(venue_verifications)
        .set({
          status: dto.decision === 'approve' ? 'approved' : 'rejected',
          reviewed_by: adminId,
          reviewed_at: new Date(),
        })
        .where(and(eq(venue_verifications.venue_id, id), eq(venue_verifications.status, 'pending')))
        .returning({ venue_id: venue_verifications.venue_id });
      if (decided.length === 0) {
        throw new ConflictException(
          'Venue verification was concurrently decided or resubmitted — re-check its status.',
        );
      }

      await tx
        .update(venues)
        .set({ is_approved: dto.decision === 'approve', updated_at: new Date() })
        .where(eq(venues.id, id));
    });

    const after = await this.findOne(id);
    await this.audit.log({
      adminId,
      action: `venue.${dto.decision}`,
      entityType: 'venue',
      entityId: id,
      before,
      after: { ...after, note: dto.note ?? null },
      ip,
    });
    this.realtime.broadcastOps('venues');

    return after;
  }

  /**
   * Admin venue profile edit — mirrors the partner update fields (name/city/
   * address/amenities/operating hours/closed days), no ownership restriction.
   * The "admin edits like the partner" workflow (Abdullah 2026-08-31): the
   * partner portal is owner-only now, so HQ gets its own PATCH.
   */
  async update(id: string, dto: UpdateVenueAdminDto, adminId: string, ip?: string) {
    const before = await this.findOne(id);

    const updates: Record<string, unknown> = {};
    if (dto.name !== undefined) updates.name = dto.name;
    if (dto.city !== undefined) updates.city = dto.city;
    if (dto.address !== undefined) updates.address = dto.address;
    if (dto.amenities !== undefined) updates.amenities = dto.amenities;
    // P1-38 (run #170): reorder/remove photos. The DTO pattern already pins
    // each path to /media/venues/<uuid>/…jpg|png|webp (no traversal), which IS
    // the admin contract: Admin is cross-venue BY DESIGN (HQ reorders/removes
    // photos on any venue, mirroring admin venue edit authority everywhere
    // else — partner/venues, disputes, reports). Stored-object GC for paths
    // removed here happens in the media module's delete path (removeVenueImage
    // is wired to the storage DELETE); bulk orphan sweep = P2-268 follow-up.
    if (dto.images !== undefined) {
      if (!Array.isArray(dto.images)) {
        throw new BadRequestException('images must be an array of photo paths.');
      }
      updates.images = [...new Set(dto.images)];
    }
    if (dto.open_hour !== undefined || dto.close_hour !== undefined) {
      const openHour = dto.open_hour ?? Number(before.open_hour ?? 8);
      const closeHour = dto.close_hour ?? Number(before.close_hour ?? 23);
      if (closeHour <= openHour) {
        throw new BadRequestException('close_hour must be after open_hour.');
      }
      updates.open_hour = openHour;
      updates.close_hour = closeHour;
    }
    for (const day of [0, 1, 2, 3, 4, 5, 6]) {
      const key = `closed_day_${day}` as keyof UpdateVenueAdminDto;
      if (dto[key] !== undefined) updates[key] = dto[key];
    }

    // P2-448 (run #257): venue map pin — both-or-neither contract. Numbers
    // set venues.location through a PostGIS WKT point; null+null clears it;
    // a half pair is a 400. The DTO decorators (IsLatitude/IsLongitude) gate
    // the numeric ranges; this branch arbitrates the pairing semantics only.
    if (dto.lat !== undefined || dto.lng !== undefined) {
      if (dto.lat === undefined || dto.lng === undefined) {
        throw new BadRequestException(
          'Provide both lat and lng together (or send both as null to clear the pin).',
        );
      }
      if (dto.lat === null && dto.lng === null) {
        updates.location = null;
      } else if (dto.lat === null || dto.lng === null) {
        throw new BadRequestException(
          'lat and lng must be numbers together, or null together to clear the pin.',
        );
      } else {
        const lat = dto.lat;
        const lng = dto.lng;
        if (
          typeof lat !== 'number' ||
          typeof lng !== 'number' ||
          lat < -90 ||
          lat > 90 ||
          lng < -180 ||
          lng > 180
        ) {
          throw new BadRequestException('lat must be -90..90 and lng must be -180..180.');
        }
        updates.location = sql`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`;
      }
    }

    if (!Object.keys(updates).length) {
      throw new BadRequestException('No changes provided.');
    }

    // P2-202 (run #132): guarded update — the .returning() rowcount turns a
    // vanished id into an immediate 404 instead of a silent no-op that still
    // lands in the audit log as a change (parity with the P2-191/192
    // predicated-update pattern; no version column exists on this table).
    const updated = await this.db
      .update(venues)
      .set(withTimestamp(updates) as never)
      .where(eq(venues.id, id))
      .returning({ id: venues.id });

    if (updated.length === 0) {
      throw new NotFoundException('Venue not found.');
    }

    const after = await this.findOne(id);
    await this.audit.log({
      adminId,
      action: 'venue.update',
      entityType: 'venue',
      entityId: id,
      before,
      after,
      ip,
    });
    this.realtime.broadcastOps('venues');

    return after;
  }

  /**
   * Ownership transfer (admin-ux-overhaul slice 4) — the "external request"
   * case: HQ reassigns a venue (and therefore its pitches — ownership flows
   * through venues.owner_id) to a new VenueOwner.
   *
   * Immediate hard transfer per Abdullah's approved semantics: audited,
   * both owners notified, no acceptance round-trip.
   *
   * P2-141 (Reviewer A run #98): the target role check was a plain read and
   * the write an unconditional WHERE-id UPDATE — a concurrent demotion of
   * the target between read and write still transferred the venue to a
   * non-owner. The venue row and the TARGET USER row are now locked
   * FOR UPDATE inside one tx and the role is re-checked from the locked
   * row; the UPDATE is owner-predicated so a concurrent transfer of the
   * same venue makes it match zero rows → 409.
   */
  async transferOwnership(id: string, dto: TransferVenueDto, adminId: string, ip?: string) {
    const before = await this.findOne(id);

    const beforeOwnerId = before.owner_id as string | null;
    if (beforeOwnerId === dto.newOwnerId) {
      throw new BadRequestException('That user already owns this venue.');
    }

    await this.db.transaction(async (tx) => {
      // Lock the venue first (deterministic order: venue row → user row —
      // every transfer takes venue-then-user, so concurrent transfers of
      // overlapping venue/user sets serialize without lock cycles).
      const [venue] = await tx
        .select({ id: venues.id, owner_id: venues.owner_id })
        .from(venues)
        .where(eq(venues.id, id))
        .for('update');

      if (!venue) {
        throw new NotFoundException('Venue not found.');
      }
      // Re-check the preconditions the audit snapshot was built from — a
      // concurrent transfer may have moved the venue between findOne and
      // the lock grant.
      if (venue.owner_id === dto.newOwnerId) {
        throw new BadRequestException('That user already owns this venue.');
      }

      // Lock the target USER row and re-check the role from the LOCKED row:
      // a concurrent demote serializes behind this tx and the re-check
      // catches it (plain-read role check was the P2-141 finding).
      const [target] = await tx
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(eq(users.id, dto.newOwnerId))
        .for('update');

      if (!target) {
        throw new NotFoundException('Target user not found.');
      }
      if (target.role !== 'VenueOwner') {
        throw new BadRequestException('Target user is not a venue owner.');
      }

      // Owner-predicated write: zero rows = concurrently transferred → 409.
      const written = await tx
        .update(venues)
        .set(withTimestamp({ owner_id: dto.newOwnerId }))
        .where(and(eq(venues.id, id), eq(venues.owner_id, venue.owner_id)))
        .returning({ id: venues.id });
      if (written.length === 0) {
        throw new ConflictException('Venue was concurrently transferred — re-check its owner.');
      }
    });

    const after = await this.findOne(id);
    await this.audit.log({
      adminId,
      action: 'venue.transfer_ownership',
      entityType: 'venue',
      entityId: id,
      before,
      after,
      ip,
    });
    this.realtime.broadcastOps('venues');

    // Notify both owners (best-effort — a notification failure must never
    // fail the transfer). subjectId carries the venue for the feed link.
    try {
      if (beforeOwnerId) {
        await this.activities.record({
          actorId: adminId,
          verb: 'venue_ownership_removed',
          subjectId: id,
          recipients: [beforeOwnerId],
          excludeActor: false,
        });
      }
      await this.activities.record({
        actorId: adminId,
        verb: 'venue_ownership_added',
        subjectId: id,
        recipients: [dto.newOwnerId],
        excludeActor: false,
      });
    } catch {
      // swallow — feed/WS fan-out is supplementary
    }

    return after;
  }
}
