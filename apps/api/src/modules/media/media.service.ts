import { BadRequestException, ConflictException, ForbiddenException, Injectable, InternalServerErrorException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { asc } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as Sentry from '@sentry/node';
import * as schema from '../../database/schema';
import { disputes, match_players, matches, users, venues } from '../../database/schema';
import {
  StorageService,
  StorageNotConfiguredError,
  StorageUploadRejectedError,
  MAX_UPLOAD_BYTES,
  MAX_AVATAR_BYTES,
  MAX_DISPUTE_BYTES,
  MAX_DISPUTE_UPLOAD_OBJECTS,
  MAX_CHAT_BYTES,
  MAX_CHAT_UPLOAD_OBJECTS,
  MAX_DM_BYTES,
  MAX_DM_UPLOAD_OBJECTS,
} from '../../common/storage/storage.service';

import { withTimestamp } from '../../common/utils/timestamp';

type DB = PostgresJsDatabase<typeof schema>;

/** venues.images cap — moderation-sane, keeps the admin grid tidy. */
export const MAX_VENUE_IMAGES = 6;
/**
 * P2-428 (run #247): dispute attachments on TERMINAL disputes (resolved /
 * rejected) are reaped 72h after their last attach evidence entry (or after
 * the terminal transition when no attach ever happened). The party-scoped
 * serve route keeps working through the grace window; after that the object
 * is storage cost with no product purpose.
 */
export const ORPHAN_GRACE_HOURS = 72;

/**
 * P2-484 (run #277, Reviewer A #277; PR-Agent r1 round-trip): the reaper's
 * per-tick work is BOUNDED, and the bounds ROTATE instead of truncating —
 * a fixed oldest-first window would re-select the same rows every tick and
 * starve everything beyond the cap (rows 1001+ would NEVER be reaped).
 * LEG A walks the stale set with an advancing OFFSET; LEG B walks the
 * candidate set with an advancing start index. Coverage: every stale row /
 * candidate prefix is visited within ceil(total/limit) ticks ASSUMING a
 * stable sort key; a row whose updated_at is bumped mid-walk (e.g. a late
 * dispute touch) can straddle a window boundary — the guarantee is then
 * "delayed, self-correcting when the walk restarts", never lost (the sweep
 * is idempotent and the offset resets on any partial window).
 */
export const ORPHAN_LEG_LIMIT = 1000;
export const ORPHAN_CANDIDATE_LIMIT = 2000;

/** UUID shape for chat-prefix match ids (mirrors storage.service UUID_RE). */
const CHAT_PREFIX_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** DM orphan-reaper candidate ids — same UUID-shape guard as the chat leg (P2-482, run #294). */
const DM_PREFIX_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Media service (P1-38, run #170): venue photo upload + serve.
 *
 * Ownership + venue validation live here (venue-scoped SQL — hex-clean:
 * no cross-module service import). The storage client (StorageService) is a
 * common/ port consumed via DI; failures map to 502 with Sentry capture so
 * a storage outage is visible, not silent.
 */
@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);
  /**
   * P2-484 (PR-Agent r1): advancing window offsets — persisted across ticks
   * so the bounded reaper ROTATES through the stale set instead of re-selecting
   * the same first N rows forever. Reset to 0 whenever a tick sees a set
   * smaller than its window (everything was covered).
   */
  private orphanLegOffset = 0;
  private orphanCandidateOffset = 0;

  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly storage: StorageService,
  ) {}

  /**
   * Store an image and APPEND it to the venue's images array in ONE flow.
   * Returns the canonical path. The append happens server-side so a client
   * crash between upload and PATCH can never orphan an image silently —
   * the venue row is the source of truth.
   */
  async uploadVenueImage(
    actorId: string,
    actorRole: string,
    venueId: string,
    file: { buffer: Buffer; size: number; mimetype?: string },
  ): Promise<{ path: string; bytes: number }> {
    if (!file || !file.buffer || !file.buffer.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new BadRequestException('Image exceeds the 5 MB limit.');
    }

    // Venue must exist; non-admins must own it (same rule as partner updateVenue).
    const [venue] = await this.db
      .select({ id: venues.id, owner_id: venues.owner_id, images: venues.images })
      .from(venues)
      .where(eq(venues.id, venueId))
      .limit(1);
    if (!venue) throw new NotFoundException('Venue not found.');
    if (actorRole !== 'Admin' && venue.owner_id !== actorId) {
      throw new ForbiddenException('You can only upload photos for your own venues.');
    }

    // Cap check against the CURRENT stored array (concurrent uploads may
    // exceed by a race; the append is idempotent-per-path so worst case is
    // a 7th image on a truly simultaneous pair — acceptable, documented).
    const current = Array.isArray(venue.images) ? (venue.images as string[]) : [];
    if (current.length >= MAX_VENUE_IMAGES) {
      throw new BadRequestException(`Venue already has the maximum of ${MAX_VENUE_IMAGES} photos.`);
    }

    let stored: { path: string; bytes: number; mime: string };
    try {
      stored = await this.storage.putVenueImage(venueId, file.buffer, file.mimetype);
    } catch (err) {
      if (err instanceof StorageNotConfiguredError) {
        // Storage env absent (Render prod has no SeaweedFS — run #216): typed
        // 503 instead of a misleading 500. Sentry stays quiet on config gaps.
        // P2-385a (run #217): matched by instanceof sentinel, not prose.
        throw new ServiceUnavailableException('Venue photo storage is not configured.');
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof StorageUploadRejectedError) {
        if (err.reason === 'bad-request-input') {
          // Run #279 (Reviewer A): the venue PUT now types its client-input
          // rejects (P2-485 pattern) — map to 400, never a wrong 500/copy.
          throw new BadRequestException('Invalid upload request.');
        }
        if (err.reason === 'unsupported-type') {
          throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
        }
        throw new BadRequestException('Image exceeds the 5 MB limit.');
      }
      if (msg.includes('unsupported image type')) {
        throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
      }
      if (msg.includes('too large')) {
        throw new BadRequestException('Image exceeds the 5 MB limit.');
      }
      Sentry.captureException(err, { tags: { scope: 'media.upload' } });
      throw new InternalServerErrorException('Image storage is unavailable — try again shortly.');
    }

    // PR-Agent r4 (run #170): ATOMIC append — the old read-then-write lost
    // concurrent uploads (two 201s, one silently gone). The array is now
    // appended SQL-side (`images || '["path"]'::jsonb`) with dedup + cap
    // evaluated INSIDE the CASE, so racing writers merge instead of overwrite.
    const updated = await this.db
      .update(venues)
      .set({
        images: sql`CASE
          WHEN ${venues.images} @> ${JSON.stringify([stored.path])}::jsonb THEN ${venues.images}
          WHEN jsonb_array_length(${venues.images}) >= ${MAX_VENUE_IMAGES} THEN ${venues.images}
          ELSE ${venues.images} || ${JSON.stringify([stored.path])}::jsonb
        END`,
        updated_at: new Date(),
      })
      .where(eq(venues.id, venueId))
      .returning({ images: venues.images });
    if (!updated.length) {
      // Venue vanished mid-request — the object is stored but unreferenced.
      await this.storage.deleteVenueImage(stored.path);
      throw new BadRequestException('Venue no longer exists.');
    }
    const result = Array.isArray(updated[0].images) ? (updated[0].images as string[]) : [];
    if (!result.includes(stored.path)) {
      // Cap or dedup said no — the object is stored but unreferenced.
      await this.storage.deleteVenueImage(stored.path);
      throw new BadRequestException(`Venue already has the maximum of ${MAX_VENUE_IMAGES} photos.`);
    }

    return { path: stored.path, bytes: stored.bytes };
  }

  /** Read a stored venue image (public serve route; bucket-pinned inside StorageService). */
  async serveVenueImage(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    // The route consumes /media/venues — the caller passes "<venueId>/<file>";
    // reconstruct the S3 key ("venues/<venueId>/<file>") defensively either way.
    const s3key = key.startsWith('venues/') ? key : `venues/${key}`;
    if (!this.storage.isManagedVenuePath(`/media/${s3key}`)) return null;
    return this.storage.getVenueImage(`/media/${s3key}`);
  }

  // ── Avatars (P2-50, run #181) ─────────────────────────────────────────────

  /**
   * Store a player avatar and persist it on the user row in ONE flow.
   * The users row is the source of truth (same rule as venue images): the
   * previous object is deleted best-effort AFTER the write lands, so a crash
   * can orphan an old object but never lose the new reference.
   * Error mapping mirrors uploadVenueImage (typed messages → 4xx/5xx).
   */
  async uploadAvatar(
    userId: string,
    file: { buffer: Buffer; size: number; mimetype?: string },
  ): Promise<{ avatarUrl: string }> {
    if (!file || !file.buffer || !file.buffer.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    if (file.size > MAX_AVATAR_BYTES) {
      throw new BadRequestException('Avatar exceeds the 2 MB limit.');
    }

    const current = await this.getCurrentUserAvatar(userId);
    if (current === undefined) throw new NotFoundException('User not found.');

    let stored: { path: string; bytes: number; mime: string };
    try {
      stored = await this.storage.putAvatar(userId, file.buffer, file.mimetype);
    } catch (err) {
      if (err instanceof StorageNotConfiguredError) {
        // P2-385a (run #217): instanceof sentinel replaces the prose match.
        throw new ServiceUnavailableException('Avatar storage is not configured.');
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof StorageUploadRejectedError) {
        if (err.reason === 'bad-request-input') {
          // Run #279 (Reviewer A): the avatar PUT now types its client-input
          // rejects (P2-485 pattern) — map to 400, never a wrong 500/copy.
          throw new BadRequestException('Invalid upload request.');
        }
        if (err.reason === 'unsupported-type') {
          throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
        }
        throw new BadRequestException('Image exceeds the avatar size limit.');
      }
      if (msg.includes('unsupported image type')) {
        throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
      }
      if (msg.includes('too large')) {
        throw new BadRequestException('Avatar exceeds the 2 MB limit.');
      }
      Sentry.captureException(err, { tags: { scope: 'media.avatarUpload' } });
      throw new InternalServerErrorException('Image storage is unavailable — try again shortly.');
    }

    const updated = await this.setUserAvatar(userId, stored.path);
    if (!updated) {
      // User vanished mid-request (PDPL purge race) — the object is stored
      // but unreferenced; clean it up and surface 404.
      await this.storage.deleteAvatar(stored.path);
      throw new NotFoundException('User not found.');
    }

    // Best-effort cleanup of the PREVIOUS object — only when it was a managed
    // avatar path of THIS user (cross-user deletes are structurally impossible:
    // the prefix check + putAvatar's userId-keyed paths pin ownership).
    if (
      current &&
      current !== stored.path &&
      this.storage.isManagedAvatarPath(current) &&
      current.startsWith(`/media/avatars/${userId}/`)
    ) {
      await this.storage.deleteAvatar(current);
    }

    return { avatarUrl: stored.path };
  }

  /** Read a stored avatar (public serve route; avatar-bucket-pinned). */
  async serveAvatar(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    const s3key = key.startsWith('avatars/') ? key : `avatars/${key}`;
    if (!this.storage.isManagedAvatarPath(`/media/${s3key}`)) return null;
    const img = await this.storage.getAvatar(`/media/${s3key}`);
    return img ? { body: img.body, contentType: img.contentType } : null;
  }

  // ── Dispute attachments (run #244) ────────────────────────────────────────

  /**
   * Store one dispute evidence image. Authorization: the caller must be a
   * roster member (match_players row) of the match the dispute belongs to, OR
   * an Admin. The returned path is then referenced by the player's
   * POST /matches/:id/dispute { evidencePaths } — the dispute row stays the
   * source of truth for which objects are evidence.
   * Error mapping mirrors uploadVenueImage/uploadAvatar.
   */
  async uploadDisputeAttachment(
    actorId: string,
    actorRole: string,
    disputeId: string,
    file: { buffer: Buffer; size: number; mimetype?: string },
  ): Promise<{ path: string; bytes: number }> {
    if (!file || !file.buffer || !file.buffer.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    if (file.size > MAX_DISPUTE_BYTES) {
      throw new BadRequestException('Attachment exceeds the 3 MB limit.');
    }

    const dispute = await this.findDispute(disputeId);
    if (!dispute) throw new NotFoundException('Dispute not found.');
    if (actorRole !== 'Admin') {
      if (!dispute.match_id || !(await this.isRosterMember(actorId, dispute.match_id))) {
        throw new ForbiddenException('Only match participants can attach dispute evidence.');
      }
    }

    let stored: { path: string; bytes: number; mime: string };
    try {
      stored = await this.storage.putDisputeAttachment(dispute.id, file.buffer, file.mimetype);
    } catch (err) {
      if (err instanceof StorageNotConfiguredError) {
        throw new ServiceUnavailableException('Dispute attachment storage is not configured.');
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof StorageUploadRejectedError) {
        if (err.reason === 'bad-request-input') {
          // Run #279 (Reviewer A): the dispute PUT now types its client-input
          // rejects (P2-485 pattern) — map to 400, never a wrong 500/copy.
          throw new BadRequestException('Invalid upload request.');
        }
        if (err.reason === 'unsupported-type') {
          throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
        }
        if (err.reason === 'surface-cap') {
          throw new ConflictException('This dispute already holds the maximum number of evidence images.');
        }
        throw new BadRequestException('Image exceeds the dispute evidence size limit.');
      }
      if (msg.includes('unsupported image type')) {
        throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
      }
      if (msg.includes('too large')) {
        throw new BadRequestException('Attachment exceeds the 3 MB limit.');
      }
      if (msg.includes('dispute upload cap reached')) {
        // P2-428 (run #247) ceiling exceeded. P2-432 (run #248): the copy now
        // points at the REAL self-service path — GET .../uploads lists stored
        // objects and DELETE .../uploads/:uploadId removes UNATTACHED ones on
        // a pre-terminal dispute (attached evidence stays immutable). The
        // stable code lets the PWA sheet render the storage-state UI.
        // P2-462 (run #265): the cap copy is ROLE-SCOPED. Stored-upload
        // management is reporter-or-Admin only (list/delete below); a
        // non-reporter roster member who fills the shared cap must not be
        // pointed at a manager they cannot open. (In-app the viewer is
        // always the reporter — see the P2-435 refutation — so this branch
        // matters for raw API clients and future surfaces.)
        const capMessage =
          actorRole === 'Admin' || dispute.reporter_id === actorId
            ? `This dispute already has the maximum of ${MAX_DISPUTE_UPLOAD_OBJECTS} evidence images stored. Open the dispute's stored uploads to remove any that are not attached, or contact support.`
            : `This dispute already has the maximum of ${MAX_DISPUTE_UPLOAD_OBJECTS} evidence images stored. The player who filed the dispute or an admin can free space from its stored uploads — try again later or contact support.`;
        throw new ConflictException({
          message: capMessage,
          code: 'DISPUTE_UPLOAD_CAP',
        });
      }
      Sentry.captureException(err, { tags: { scope: 'media.disputeUpload' } });
      throw new InternalServerErrorException('Image storage is unavailable — try again shortly.');
    }

    // Orphan guard: the dispute may have been deleted (reporter purge cascade)
    // while the PUT was in flight — the object would be unreferenced forever.
    if (!(await this.findDispute(dispute.id))) {
      await this.storage.deleteDisputeAttachment(stored.path);
      throw new NotFoundException('Dispute no longer exists.');
    }

    return { path: stored.path, bytes: stored.bytes };
  }

  /**
   * PR-Agent r7 (run #244): party-scoped read — the caller must be a roster
   * member of the attachment's match OR an Admin. Returns null on ANY denial
   * (foreign caller, unknown key) so the route renders a uniform 404 that
   * never reveals whether the object exists. Controller unwraps the
   * disputeId from the served key and passes the actor through.
   */
  async serveDisputeAttachmentForActor(
    actorId: string,
    actorRole: string,
    key: string,
  ): Promise<{ body: Buffer; contentType: string } | null> {
    const s3key = key.startsWith('disputes/') ? key : `disputes/${key}`;
    const path = `/media/${s3key}`;
    if (!this.storage.isManagedDisputePath(path)) return null;
    if (actorRole !== 'Admin') {
      // /media/disputes/<uuid>/<sha>.<ext> → split ['','media','disputes',<uuid>,…] → [3].
      // (Run #244 live-E2E catch: index [2] read the literal 'disputes' segment
      // and 404'd EVERY non-admin reader including roster members.)
      const disputeId = path.split('/')[3];
      const dispute = await this.findDispute(disputeId);
      if (!dispute?.match_id || !(await this.isRosterMember(actorId, dispute.match_id))) {
        return null;
      }
    }
    const img = await this.storage.getDisputeAttachment(path);
    return img ? { body: img.body, contentType: img.contentType } : null;
  }

  private async findDispute(disputeId: string): Promise<
    { id: string; match_id: string | null; reporter_id: string } | undefined
  > {
    const [row] = await this.db
      .select({ id: disputes.id, match_id: disputes.match_id, reporter_id: disputes.reporter_id })
      .from(disputes)
      .where(eq(disputes.id, disputeId))
      .limit(1);
    return row;
  }

  /**
   * P2-432 (run #248): the reporter's (or Admin's) view of what counts
   * against a dispute's stored-upload ceiling. Returns the DISPUTE row shape
   * plus the storage LIST — attached evidence paths are flattened from the
   * evidence entries so the UI can distinguish removable (unattached) from
   * immutable (attached) objects without parsing evidence itself.
   */
  async listDisputeUploads(
    actorId: string,
    actorRole: string,
    disputeId: string,
  ): Promise<{
    disputeId: string;
    terminal: boolean;
    attachedPaths: string[];
    uploads: Array<{ uploadId: string; path: string; lastModifiedIso: string | null }>;
  }> {
    const [dispute] = await this.db
      .select({
        id: disputes.id,
        reporter_id: disputes.reporter_id,
        status: disputes.status,
        evidence: disputes.evidence,
      })
      .from(disputes)
      .where(eq(disputes.id, disputeId))
      .limit(1);
    // Uniform 404 for unknown OR non-party callers (no existence leak — the
    // party-scoped serve precedent, P2-428/r7).
    if (!dispute || (actorRole !== 'Admin' && dispute.reporter_id !== actorId)) {
      throw new NotFoundException('Dispute not found.');
    }
    const attachedPaths = Array.isArray(dispute.evidence)
      ? (dispute.evidence as Array<{ action?: string; paths?: string[] }>).flatMap((e) =>
          e.action === 'attach' && Array.isArray(e.paths) ? e.paths : [],
        )
      : [];
    const objects = await this.storage.listDisputeObjects(`disputes/${disputeId.toLowerCase()}/`);
    return {
      disputeId: dispute.id,
      terminal: dispute.status === 'resolved' || dispute.status === 'rejected',
      attachedPaths,
      uploads: objects.map((o) => ({
        uploadId: o.uploadId,
        path: `/media/${o.key}`,
        lastModifiedIso: o.lastModified ? o.lastModified.toISOString() : null,
      })),
    };
  }

  /**
   * P2-432 (run #248): reporter/admin removal of ONE unattached stored upload
   * on a pre-terminal dispute. The ceiling stays a storage-cost guard; the
   * product rule (attach cap, immutability after attach) is untouched. Order
   * matters: authz → terminal guard → attached guard → EXISTS in storage.
   */
  async deleteDisputeUpload(
    actorId: string,
    actorRole: string,
    disputeId: string,
    uploadId: string,
  ): Promise<{ removed: true }> {
    const [dispute] = await this.db
      .select({
        id: disputes.id,
        reporter_id: disputes.reporter_id,
        status: disputes.status,
        evidence: disputes.evidence,
      })
      .from(disputes)
      .where(eq(disputes.id, disputeId))
      .limit(1);
    if (!dispute || (actorRole !== 'Admin' && dispute.reporter_id !== actorId)) {
      throw new NotFoundException('Dispute not found.');
    }
    if (dispute.status === 'resolved' || dispute.status === 'rejected') {
      // Terminal: the 72h reaper owns these objects — self-service removal
      // would race the reaper's evidence-anchored decisions.
      throw new ConflictException({
        message: 'This dispute is resolved — stored evidence is managed by the system now.',
        code: 'DISPUTE_TERMINAL',
      });
    }
    const attachedPaths = Array.isArray(dispute.evidence)
      ? (dispute.evidence as Array<{ action?: string; paths?: string[] }>).flatMap((e) =>
          e.action === 'attach' && Array.isArray(e.paths) ? e.paths : [],
        )
      : [];
    const path = `/media/disputes/${disputeId.toLowerCase()}/${uploadId}.`;
    if (attachedPaths.some((p) => p.startsWith(path))) {
      // Attached evidence is immutable while the dispute is live (admins
      // rule on it); deleting the object would silently blank an admin view.
      throw new ConflictException({
        message: 'This image is attached as evidence and cannot be removed.',
        code: 'DISPUTE_UPLOAD_ATTACHED',
      });
    }
    // PR-Agent r2 MINOR (run #248, ACCEPTED): the attached-guard above is
    // check-then-act — a concurrent attach committing between the evidence
    // read and the storage DELETE could theoretically strip a just-attached
    // object. Window requires two tabs racing an identical-content re-upload
    // + attach within milliseconds; a re-upload restores the key (content-
    // addressed), and the PWA awaits its rollbacks (r1 fix) so the client
    // side cannot self-race. Row-locking the disputes row here would serialize
    // every upload behind the evidence read — not worth it for this window.
    const result = await this.storage.deleteDisputeUpload(disputeId, uploadId);
    if (!result.removed) {
      // The LIST in StorageService found nothing at this key: unknown upload
      // (bad id from the client) or a storage hiccup — 404, never false
      // success. Client can retry via Refresh.
      throw new NotFoundException('Stored upload not found.');
    }
    return { removed: true };
  }

  private async isRosterMember(userId: string, matchId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: match_players.id })
      .from(match_players)
      .where(and(eq(match_players.match_id, matchId), eq(match_players.user_id, userId)))
      .limit(1);
    return !!row;
  }

  // ── Match-chat photos (P1-3 media leg, run #275) ─────────────────────────

  /**
   * Store one match-chat image. Authorization mirrors the lobby itself: the
   * caller must be a roster member of the match (Admins are NOT exempt —
   * unlike disputes there is no admin workflow over lobby chat; a non-member
   * admin gets 403 like anyone else). The returned managed path is then
   * referenced by the client's message send (`attachmentPath`); the message
   * row is the source of truth for which object belongs to which message
   * (same upload-then-reference contract as dispute evidence).
   * Error mapping mirrors uploadVenueImage/uploadAvatar/uploadDisputeAttachment.
   */
  async uploadChatImage(
    actorId: string,
    matchId: string,
    file: { buffer: Buffer; size: number; mimetype?: string },
  ): Promise<{ path: string; bytes: number }> {
    if (!file || !file.buffer || !file.buffer.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    if (file.size > MAX_CHAT_BYTES) {
      throw new BadRequestException('Photo exceeds the 3 MB limit.');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(matchId)) {
      throw new BadRequestException('matchId must be a valid match id.');
    }
    if (!(await this.isRosterMember(actorId, matchId))) {
      throw new ForbiddenException('Only match participants can send chat photos.');
    }

    let stored: { path: string; bytes: number; mime: string };
    try {
      stored = await this.storage.putChatImage(matchId, file.buffer, file.mimetype);
    } catch (err) {
      if (err instanceof StorageNotConfiguredError) {
        throw new ServiceUnavailableException('Chat photo storage is not configured.');
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof StorageUploadRejectedError) {
        if (err.reason === 'bad-request-input') {
          // P2-485 (run #277): malformed matchId / empty body are client-input
          // conditions — typed rejection maps to 400, never a 500.
          throw new BadRequestException('Invalid upload request.');
        }
        if (err.reason === 'unsupported-type') {
          throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
        }
        if (err.reason === 'surface-cap') {
          // Abuse-cost ceiling — stable code so the PWA renders authored copy.
          throw new ConflictException({
            message: `This match's chat already holds the maximum of ${MAX_CHAT_UPLOAD_OBJECTS} photos.`,
            code: 'CHAT_UPLOAD_CAP',
          });
        }
        throw new BadRequestException('Photo exceeds the 3 MB limit.');
      }
      if (msg.includes('unsupported image type')) {
        throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
      }
      if (msg.includes('too large')) {
        throw new BadRequestException('Photo exceeds the 3 MB limit.');
      }
      if (msg.includes('chat upload cap reached')) {
        // Abuse-cost ceiling — stable code so the PWA renders authored copy.
        throw new ConflictException({
          message: `This match's chat already holds the maximum of ${MAX_CHAT_UPLOAD_OBJECTS} photos.`,
          code: 'CHAT_UPLOAD_CAP',
        });
      }
      Sentry.captureException(err, { tags: { scope: 'media.chatUpload' } });
      throw new InternalServerErrorException('Image storage is unavailable — try again shortly.');
    }
    return { path: stored.path, bytes: stored.bytes };
  }

  /**
   * PR-Agent r7 precedent (run #244): member-scoped read — the caller must be
   * a roster member of the match the image belongs to. Returns null on ANY
   * denial (foreign caller, unknown key) so the route renders a uniform 404
   * that never reveals whether the object exists.
   */
  async serveChatImageForActor(
    actorId: string,
    key: string,
  ): Promise<{ body: Buffer; contentType: string } | null> {
    const s3key = key.startsWith('chat/') ? key : `chat/${key}`;
    const path = `/media/${s3key}`;
    if (!this.storage.isManagedChatPath(path)) return null;
    // /media/chat/<uuid>/<sha256>.<ext> → split ['','media','chat',<uuid>,…] → [3].
    // (The run #244 live-E2E catch: index [2] reads the literal 'chat' segment.)
    const matchId = path.split('/')[3];
    if (!(await this.isRosterMember(actorId, matchId))) return null;
    const img = await this.storage.getChatImage(path);
    return img ? { body: img.body, contentType: img.contentType } : null;
  }

  // ── DM photos (P2-482, run #294) — upload + serve, mirroring the chat
  //    leg's contracts. Participant gate mirrors isRosterMember: a private
  //    DB query (this module deliberately does not import ConversationsService
  //    — same no-cross-module-import decision documented on isRosterMember).

  /** Membership proof for the DM surface: the caller is a conversation participant. */
  private async isConversationParticipant(userId: string, conversationId: string): Promise<boolean> {
    const [cp] = await this.db
      .select({ id: schema.conversation_participants.id })
      .from(schema.conversation_participants)
      .where(
        and(
          eq(schema.conversation_participants.conversation_id, conversationId),
          eq(schema.conversation_participants.user_id, userId),
        ),
      )
      .limit(1);
    return !!cp;
  }

  /**
   * Store a DM image. Caller must be a conversation participant; keys are
   * content-addressed and capped per conversation (MAX_DM_UPLOAD_OBJECTS).
   * Error mapping mirrors uploadChatImage (P2-485 typed-rejection contract).
   */
  async uploadDmImage(
    actorId: string,
    conversationId: string,
    file: { buffer: Buffer; size: number; mimetype?: string },
  ): Promise<{ path: string; bytes: number }> {
    if (!file || !file.buffer || !file.buffer.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    if (file.size > MAX_DM_BYTES) {
      throw new BadRequestException('Photo exceeds the 3 MB limit.');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(conversationId)) {
      throw new BadRequestException('conversationId must be a valid conversation id.');
    }
    if (!(await this.isConversationParticipant(actorId, conversationId))) {
      throw new ForbiddenException('Only conversation participants can send photos.');
    }

    let stored: { path: string; bytes: number; mime: string };
    try {
      stored = await this.storage.putDmImage(conversationId, file.buffer, file.mimetype);
    } catch (err) {
      if (err instanceof StorageNotConfiguredError) {
        throw new ServiceUnavailableException('DM photo storage is not configured.');
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof StorageUploadRejectedError) {
        if (err.reason === 'bad-request-input') {
          // P2-485 contract: client-input conditions are 400, never a 500.
          throw new BadRequestException('Invalid upload request.');
        }
        if (err.reason === 'unsupported-type') {
          throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
        }
        if (err.reason === 'surface-cap') {
          // Abuse-cost ceiling — stable code so the PWA renders authored copy.
          throw new ConflictException({
            message: `This conversation already holds the maximum of ${MAX_DM_UPLOAD_OBJECTS} photos.`,
            code: 'DM_UPLOAD_CAP',
          });
        }
        throw new BadRequestException('Photo exceeds the 3 MB limit.');
      }
      if (msg.includes('unsupported image type')) {
        throw new BadRequestException('Only JPEG, PNG or WebP images are accepted.');
      }
      if (msg.includes('too large')) {
        throw new BadRequestException('Photo exceeds the 3 MB limit.');
      }
      if (msg.includes('dm upload cap reached')) {
        throw new ConflictException({
          message: `This conversation already holds the maximum of ${MAX_DM_UPLOAD_OBJECTS} photos.`,
          code: 'DM_UPLOAD_CAP',
        });
      }
      Sentry.captureException(err, { tags: { scope: 'media.dmUpload' } });
      throw new InternalServerErrorException('Image storage is unavailable — try again shortly.');
    }
    return { path: stored.path, bytes: stored.bytes };
  }

  /**
   * Participant-scoped read — the caller must be a participant of the
   * conversation the image belongs to. Returns null on ANY denial (foreign
   * caller, unknown key) so the route renders a uniform 404 that never
   * reveals whether the object exists (run-#244 precedent).
   */
  async serveDmImageForActor(
    actorId: string,
    key: string,
  ): Promise<{ body: Buffer; contentType: string } | null> {
    const s3key = key.startsWith('dm/') ? key : `dm/${key}`;
    const path = `/media/${s3key}`;
    if (!this.storage.isManagedDmPath(path)) return null;
    // /media/dm/<uuid>/<sha256>.<ext> → split ['','media','dm',<uuid>,…] → [3].
    const conversationId = path.split('/')[3];
    if (!(await this.isConversationParticipant(actorId, conversationId))) return null;
    const img = await this.storage.getDmImage(path);
    return img ? { body: img.body, contentType: img.contentType } : null;
  }

  /** Current avatar_url of a user, or null when missing/unset; null-null = no user. */
  private async getCurrentUserAvatar(userId: string): Promise<string | null | undefined> {
    const [row] = await this.db
      .select({ avatar_url: users.avatar_url })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return row ? row.avatar_url : undefined;
  }

  /** Guarded avatar write; returns false when the user row vanished (purge race). */
  private async setUserAvatar(userId: string, path: string): Promise<boolean> {
    const updated = await this.db
      .update(users)
      // withTimestamp (run #277, Reviewer A #277 minor): the users table's
      // other writers all stamp updated_at explicitly — the avatar write
      // silently stalled it.
      .set(withTimestamp({ avatar_url: path }))
      .where(eq(users.id, userId))
      .returning({ id: users.id });
    return updated.length > 0;
  }

  /** Remove a path from the venue's array (admin/partner form delete button). */
  async removeVenueImage(actorId: string, actorRole: string, venueId: string, path: string): Promise<string[]> {
    const [venue] = await this.db
      .select({ id: venues.id, owner_id: venues.owner_id })
      .from(venues)
      .where(eq(venues.id, venueId))
      .limit(1);
    if (!venue) throw new NotFoundException('Venue not found.');
    if (actorRole !== 'Admin' && venue.owner_id !== actorId) {
      throw new ForbiddenException('You can only edit your own venues.');
    }
    if (!this.storage.isManagedVenuePath(path)) {
      throw new BadRequestException('Not a managed venue image path.');
    }
    // PR-Agent r2 (run #170): scope the delete to THIS venue's key prefix —
    // the generic managed-prefix check alone would let a partner delete
    // another venue's stored object by naming its path (tenant isolation).
    const venuePrefix = `/media/venues/${venueId}/`;
    if (!path.startsWith(venuePrefix)) {
      throw new BadRequestException('Image path does not belong to this venue.');
    }

    // PR-Agent r4 (run #170): ATOMIC remove so a remove racing an append
    // cannot resurrect or duplicate entries.
    // PR-Agent r10 (run #171, live-PG-verified): `jsonb - jsonb` DOES NOT
    // EXIST as an operator — the r4 cast form 500s at runtime. `jsonb - text`
    // deletes the matching string element and keeps atomicity (verified on
    // the staging DB: `'"[\"a\",\"b\"]"'::jsonb - 'a'` → `["b"]`).
    const updated = await this.db
      .update(venues)
      .set({
        images: sql`${venues.images} - ${path}`,
        updated_at: new Date(),
      })
      .where(eq(venues.id, venueId))
      .returning({ images: venues.images });
    const next = Array.isArray(updated[0]?.images) ? (updated[0]!.images as string[]) : [];
    await this.storage.deleteVenueImage(path);
    return next;
  }

  /**
   * P2-428 (run #247): reap ORPHAN dispute attachments.
   *
   * An "orphan" = a stored object under `disputes/<disputeId>/` whose dispute
   * has reached a TERMINAL status (resolved/rejected) AND (a) carries no
   * attach evidence entry at all AND the dispute's terminal transition is
   * older than ORPHAN_GRACE_HOURS (updated_at is stamped by every status
   * writer), or (b) carries attach entries whose NEWEST is older than
   * ORPHAN_GRACE_HOURS measured from NOW (the grace window protects recent
   * evidence regardless of when the dispute resolved — the doc/code pair is
   * deliberately "newest attach < now - grace", NOT anchored to the
   * transition). Evidence entries are the source of truth (the board
   * row's accepted design); object age alone never deletes a live-open
   * dispute's uploads. Parties may legitimately keep viewing proof via the
   * party-scoped serve route while their appeal is live, so 'opened' and
   * 'under_review' disputes are NEVER reaped.
   *
   * Failure-contained like the SLA sweep: a tick never throws; deletes are
   * per-object; storage-down is Sentry-tagged and retried on the next tick.
   * A PER-OBJECT AGE FLOOR also applies (PR-Agent r1, run #247): an object
   * uploaded within the grace window is spared even on an otherwise-orphan
   * dispute — deletion requires BOTH an orphan dispute state AND an object
   * older than the grace cutoff. Returns the number of objects deleted.
   */
  async reapOrphanDisputeAttachments(): Promise<number> {
    let deleted = 0;
    let failed = 0;
    // Run #279 (Reviewer A): count prefixes whose listing could not PROVE
    // completion — the tick-level signal fires when this is non-zero.
    let disputeListOutages = 0;
    try {
      const stale = await this.db
        .select({ id: disputes.id, evidence: disputes.evidence, updatedAt: disputes.updated_at })
        .from(disputes)
        .where(
          and(
            inArray(disputes.status, ['resolved', 'rejected']),
            lt(
              disputes.updated_at,
              sql`now() - (${ORPHAN_GRACE_HOURS} * interval '1 hour')`,
            ),
          ),
        );
      const graceCutoff = Date.now() - ORPHAN_GRACE_HOURS * 3_600_000;
      const objectCutoff = new Date(graceCutoff);
      for (const row of stale) {
        const entries = Array.isArray(row.evidence)
          ? (row.evidence as Array<{ action?: string; at?: string }>)
          : [];
        const attachTimes = entries
          .filter((e) => e?.action === 'attach' && typeof e.at === 'string')
          .map((e) => Date.parse(e.at as string))
          .filter((t) => !Number.isNaN(t));
        const newestAttach = attachTimes.length > 0 ? Math.max(...attachTimes) : null;
        const isOrphan =
          (attachTimes.length === 0 && row.updatedAt.getTime() < graceCutoff) ||
          (newestAttach !== null && newestAttach < graceCutoff);
        if (!isOrphan) continue;
        // Run #279 (Reviewer A): Checked listing — a storage outage must
        // SIGNAL (warn + Sentry), never masquerade as "nothing to delete".
        // A partially-read bucket is never deleted from.
        const listing = await this.storage.listDisputeObjectsChecked(
          `disputes/${row.id.toLowerCase()}/`,
        );
        if (!listing.listed) {
          disputeListOutages += 1;
          this.logger.warn(
            `orphan dispute reaper list failed (skipped this tick): disputes/${row.id.toLowerCase()}/`,
          );
          continue;
        }
        for (const obj of listing.objects) {
          if (obj.lastModified === null || obj.lastModified >= objectCutoff) continue;
          try {
            // deleteDisputeAttachment consumes MANAGED paths (/media/…) — it
            // resolves them via resolveManagedObject and refuses anything
            // else (silent no-op). The LIST returns RAW S3 keys, so the
            // /media/ prefix is added HERE (PR-Agent r4, run #247: the
            // un-prefixed call deleted nothing while counting successes).
            await this.storage.deleteDisputeAttachment(`/media/${obj.key}`);
            deleted += 1;
          } catch (err) {
            failed += 1;
            this.logger.warn(
              `orphan reaper delete failed: ${obj.key}: ${(err as Error).message}`,
            );
          }
        }
      }
    } catch (err) {
      this.logger.error(`orphan dispute-attachment sweep failed: ${(err as Error).message}`);
      Sentry.captureException(err, { tags: { scope: 'media.orphanReaper' } });
    }
    // Run #279 (Reviewer A): listing outages now REACH the signal — under the
    // old fail-open lister this condition was unreachable (dead telemetry).
    if (disputeListOutages > 0) {
      this.logger.warn(
        `orphan dispute reaper: ${disputeListOutages} prefix list(s) failed — skipped this tick`,
      );
      Sentry.captureMessage(
        `orphan dispute-attachment prefix list(s) failed — skipped this tick`,
        { level: 'warning', tags: { scope: 'media.orphanReaper' } },
      );
    }
    if (failed > 0) {
      Sentry.captureMessage(
        `orphan dispute-attachment deletes failed for ${failed} object(s)`,
        { level: 'warning', tags: { scope: 'media.orphanReaper' } },
      );
    }
    return deleted;
  }

  /**
   * P2-479 (run #276): reap ORPHAN match-chat photo attachments.
   *
   * Mirrors the P2-428 dispute reaper's safety shape: the MATCH ROW is the
   * source of truth (leg A = terminal status with a stale updated_at; leg B
   * = row no longer exists), the shared ORPHAN_GRACE_HOURS (72h) window
   * applies BOTH to the match state and as a per-object age floor, and a
   * tick never throws (per-object deletes are failure-contained;
   * storage-down is Sentry-tagged and retried on the next tick).
   * Object age alone never deletes anything.
   *
   * Two legs:
   *   LEG A — TERMINAL matches (Completed / Cancelled) whose latest status
   *     change is older than the grace window (`matches.updated_at` is
   *     stamped by EVERY terminal-status writer — audited run #276 against
   *     the PR-Agent r2 stale-anchor challenge: completeMatch and
   *     cancelMatch write via withTimestamp, the autoComplete bulk UPDATE
   *     and the auto-cancel guard carry explicit `updated_at = NOW()` in
   *     their raw SQL; no other module writes matches.status). Live
   *     Open/Full/InProgress matches are NEVER touched; an
   *     upload that crashed between PUT and send self-heals into leg A when
   *     the match later reaches a terminal status (or into leg B on
   *     hard-delete). A bucket-wide unreferenced scan would need a
   *     cross-module service import (hex boundary) and is deliberately out
   *     of scope for this pass.
   *   LEG B — chat prefixes whose owning match row no longer exists
   *     (hard-delete / PDPL purge): `match_messages` cascades away, so the
   *     serve route can never resolve the id while the bytes keep holding
   *     the per-match upload cap. Prefix ids that are not UUID-shaped are
   *     foreign/tempered keys — skip, never delete.
   *
   * After the reap, `chatUrl` links to reaped objects degrade to the
   * graceful photo-unavailable state (same story the dispute reaper
   * shipped with). Returns the number of objects deleted.
   */
  async reapOrphanChatAttachments(): Promise<number> {
    let deleted = 0;
    const listFailed: string[] = [];
    let listOutages = 0;
    const objectCutoff = new Date(Date.now() - ORPHAN_GRACE_HOURS * 3_600_000);
    try {
      // LEG A: terminal matches past the grace window. Ordered + bounded
      // (P2-484): the terminal set grows monotonically — the window ROTATES
      // via the advancing offset (PR-Agent r1: a fixed oldest-first window
      // would re-select the same rows every tick and starve rows 1001+).
      const staleMatches = await this.db
        .select({ id: matches.id, updatedAt: matches.updated_at })
        .from(matches)
        .where(
          and(
            inArray(matches.status, ['Completed', 'Cancelled']),
            lt(
              matches.updated_at,
              sql`now() - (${ORPHAN_GRACE_HOURS} * interval '1 hour')`,
            ),
          ),
        )
        .orderBy(asc(matches.updated_at))
        .limit(ORPHAN_LEG_LIMIT)
        .offset(this.orphanLegOffset);
      // Advance/rotate: when the window covered everything that remains,
      // restart from the oldest; otherwise step past what this tick swept.
      this.orphanLegOffset =
        staleMatches.length < ORPHAN_LEG_LIMIT ? 0 : this.orphanLegOffset + ORPHAN_LEG_LIMIT;
      for (const row of staleMatches) {
        const res = await this.reapChatPrefix(`chat/${row.id.toLowerCase()}/`, objectCutoff);
        deleted += res.deleted;
        listFailed.push(...res.listFailed);
        if (!res.listed) listOutages += 1;
      }

      // LEG B: chat prefixes whose owning match row is gone entirely
      // (hard-delete / PDPL purge). Candidates are the DISTINCT UUID-shaped
      // prefix ids present in the bucket (anything else is a foreign or
      // tempered key — skip, never delete); a live-row IN query over those
      // ids decides which prefixes are ownerless.
      // Run #279 (Reviewer A): the bucket-wide listing is CHECKED — under
      // the old fail-open lister, a storage outage produced `[]` which the
      // leg read as "no candidates" (a false-clean tick). An outage now
      // skips the leg and counts toward the tick-level signal.
      // P2-484: cap the IN query — the candidate window ROTATES through the
      // bucket set via the advancing start index (PR-Agent r1: bucket listing
      // order is insertion order, so a fixed head slice could starve prefixes
      // beyond the window forever).
      const bucketListing = await this.storage.listChatObjectsChecked('chat/');
      if (!bucketListing.listed) {
        // Run #279 (Reviewer A): an unreadable bucket is an outage, not an
        // empty bucket — count it so the tick-level signal fires below.
        listOutages += 1;
        this.logger.warn(
          `orphan chat reaper: bucket-wide candidate list failed — LEG B skipped this tick`,
        );
      }
      const candidates = bucketListing.listed
        ? Array.from(
            new Set(
              bucketListing.objects
                .map((o) => {
                  const id = o.key.split('/')[1] ?? '';
                  return CHAT_PREFIX_ID_RE.test(id) ? id.toLowerCase() : null;
                })
                .filter((id): id is string => id !== null),
            ),
          )
        : [];
      let window = candidates;
      if (candidates.length > ORPHAN_CANDIDATE_LIMIT) {
        const start = this.orphanCandidateOffset % candidates.length;
        window = candidates.slice(start, start + ORPHAN_CANDIDATE_LIMIT);
        if (window.length < ORPHAN_CANDIDATE_LIMIT) {
          // wrap-around window: prepend from the head so the tick still
          // processes exactly ORPHAN_CANDIDATE_LIMIT candidates
          window = [...window, ...candidates.slice(0, ORPHAN_CANDIDATE_LIMIT - window.length)];
        }
        this.orphanCandidateOffset = (start + ORPHAN_CANDIDATE_LIMIT) % candidates.length;
      } else {
        this.orphanCandidateOffset = 0;
      }
      const existingRows =
        window.length > 0
          ? await this.db
              .select({ id: matches.id })
              .from(matches)
              .where(inArray(matches.id, window))
          : [];
      const existing = new Set(existingRows.map((r) => r.id.toLowerCase()));
      for (const id of window) {
        if (existing.has(id)) continue;
        const res = await this.reapChatPrefix(`chat/${id}/`, objectCutoff);
        deleted += res.deleted;
        listFailed.push(...res.listFailed);
        if (!res.listed) listOutages += 1;
      }

      // LEG C (P2-482, run #294): dm/ prefixes whose owning CONVERSATION row
      // is gone entirely (hard-delete / PDPL purge — personal_messages and
      // conversation_participants cascade). Same candidate shape as LEG B:
      // DISTINCT UUID-shaped prefix ids from a CHECKED bucket listing
      // (outage → leg skipped + counted), a live-row IN query decides
      // ownerless prefixes, foreign/tempered keys are skipped forever.
      // DM photos deliberately keep their own dm/ prefix space — LEG B
      // matches chat/<matchId>/ against the MATCHES table, so a dm photo
      // stored under chat/ would be reaped while its conversation lives.
      const dmListing = await this.storage.listDmObjectsChecked('dm/');
      if (!dmListing.listed) {
        listOutages += 1;
        this.logger.warn(
          `orphan chat reaper: dm bucket-wide candidate list failed — LEG C skipped this tick`,
        );
      }
      const dmCandidates = dmListing.listed
        ? Array.from(
            new Set(
              dmListing.objects
                .map((o) => {
                  const id = o.key.split('/')[1] ?? '';
                  return DM_PREFIX_ID_RE.test(id) ? id.toLowerCase() : null;
                })
                .filter((id): id is string => id !== null),
            ),
          )
        : [];
      const existingConvRows =
        dmCandidates.length > 0
          ? await this.db
              .select({ id: schema.conversations.id })
              .from(schema.conversations)
              .where(inArray(schema.conversations.id, dmCandidates))
          : [];
      const existingConvs = new Set(existingConvRows.map((r) => r.id.toLowerCase()));
      for (const id of dmCandidates) {
        if (existingConvs.has(id)) continue;
        const res = await this.reapDmPrefix(`dm/${id}/`, objectCutoff);
        deleted += res.deleted;
        listFailed.push(...res.listFailed);
        if (!res.listed) listOutages += 1;
      }
    } catch (err) {
      this.logger.error(`orphan chat-attachment sweep failed: ${(err as Error).message}`);
      Sentry.captureException(err, { tags: { scope: 'media.chatOrphanReaper' } });
    }
    if (listOutages > 0) {
      // Storage-READ outages are surfaced separately from delete failures
      // (PR-Agent r2, run #276): a persistent listing outage silently skips
      // prefixes every tick — that must be visible, not just warn-logged.
      Sentry.captureMessage(
        `orphan chat-attachment sweep: ${listOutages} prefix list(s) failed — skipped this tick`,
        { level: 'warning', tags: { scope: 'media.chatOrphanReaper' } },
      );
    }
    if (listFailed.length > 0) {
      Sentry.captureMessage(
        `orphan chat-attachment sweep: ${listFailed.length} delete(s) failed (${listFailed.join(', ')})`,
        {
          level: 'warning',
          tags: { scope: 'media.chatOrphanReaper' },
        },
      );
    }
    return deleted;
  }

  /**
   * Reap one match-chat prefix: list the raw S3 keys, delete each object
   * whose LastModified predates the grace cutoff (per-object age floor —
   * a photo sent moments before terminal status is spared even on an
   * orphan match), consuming MANAGED paths via deleteChatImage (the raw
   * LIST key gets the /media/ prefix added HERE — the P2-428 r4 lesson:
   * the un-prefixed call deleted nothing while counting successes).
   * Never throws; storage failures are counted in the result.
   */
  private async reapChatPrefix(
    prefix: string,
    objectCutoff: Date,
  ): Promise<{ deleted: number; listFailed: string[]; listed: boolean }> {
    let deleted = 0;
    const listFailed: string[] = [];
    let objects: Array<{ key: string; uploadId: string; lastModified: Date | null }> = [];
    try {
      // Run #279 (Reviewer A): Checked listing. The pre-refactor call was
      // DEAD TELEMETRY — the fail-open lister swallowed every storage error
      // into `[]`, so `listed:false` could never fire. With the Checked
      // lister, a persistent outage now trips the tick-level Sentry signal
      // below instead of silently skipping prefixes forever.
      const listing = await this.storage.listChatObjectsChecked(prefix);
      if (!listing.listed) {
        return { deleted, listFailed, listed: false };
      }
      objects = listing.objects;
    } catch (err) {
      this.logger.warn(`orphan chat reaper list failed: ${prefix}: ${(err as Error).message}`);
      return { deleted, listFailed, listed: false };
    }
    for (const obj of objects) {
      if (obj.lastModified === null || obj.lastModified >= objectCutoff) continue;
      try {
        await this.storage.deleteChatImage(`/media/${obj.key}`);
        deleted += 1;
      } catch (err) {
        listFailed.push(obj.key);
        this.logger.warn(
          `orphan chat reaper delete failed: ${obj.key}: ${(err as Error).message}`,
        );
      }
    }
    return { deleted, listFailed, listed: true };
  }

  /**
   * LEG C delete helper (P2-482, run #294) — same contract as reapChatPrefix
   * but prefix-pinned to the dm/ surface (deleteDmImage resolves ONLY
   * /media/dm keys, so this can never delete a chat/venue/avatar object).
   */
  private async reapDmPrefix(
    prefix: string,
    objectCutoff: Date,
  ): Promise<{ deleted: number; listFailed: string[]; listed: boolean }> {
    let deleted = 0;
    const listFailed: string[] = [];
    let objects: Array<{ key: string; uploadId: string; lastModified: Date | null }> = [];
    try {
      const listing = await this.storage.listDmObjectsChecked(prefix);
      if (!listing.listed) {
        return { deleted, listFailed, listed: false };
      }
      objects = listing.objects;
    } catch (err) {
      this.logger.warn(`orphan dm reaper list failed: ${prefix}: ${(err as Error).message}`);
      return { deleted, listFailed, listed: false };
    }
    for (const obj of objects) {
      if (obj.lastModified === null || obj.lastModified >= objectCutoff) continue;
      try {
        await this.storage.deleteDmImage(`/media/${obj.key}`);
        deleted += 1;
      } catch (err) {
        listFailed.push(obj.key);
        this.logger.warn(
          `orphan dm reaper delete failed: ${obj.key}: ${(err as Error).message}`,
        );
      }
    }
    return { deleted, listFailed, listed: true };
  }
}
