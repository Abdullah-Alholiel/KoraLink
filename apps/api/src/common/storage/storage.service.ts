import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, randomUUID } from 'crypto';
import * as Sentry from '@sentry/node';

/**
 * Minimal S3 client for the self-hosted SeaweedFS gateway (P1-38, run #170).
 *
 * Zero-dependency AWS SigV4 (aws-sdk is intentionally NOT a dependency —
 * a 3-package tree + heavy install for four operations on one fixed endpoint;
 * docs/plans/upload-pipeline-vps/00-plan.md keeps storage lean).
 *
 * Contract with the storage service (koralink-storage.service, 127.0.0.1:8333):
 * - PUT /<bucket>/<key>  (SigV4, payload hash in header)
 * - GET  /<bucket>/<key> (SigV4)
 * - DELETE /<bucket>/<key> (SigV4)
 * Keys are sha256-prefixed and immutable — uploads never overwrite a different
 * object, and deletes only target keys this module generated.
 */

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
/** 5 MB — venue photos, not originals. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** 2 MB — avatars are small square photos; the client downscale target. */
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
/** 3 MB — dispute evidence (transaction screenshots / pitch photos), run #244. */
export const MAX_DISPUTE_BYTES = 3 * 1024 * 1024;
/**
 * 3 MB — match-chat photos (P1-3 media leg, run #275). Phone-camera shots at
 * chat resolution; same ceiling class as dispute evidence. The PWA mirrors
 * this client-side pre-check (chatSheet.photoTooLarge).
 */
export const MAX_CHAT_BYTES = 3 * 1024 * 1024;
/** Hard ceiling on STORED chat-image objects per match (abuse-cost guard). */
export const MAX_CHAT_UPLOAD_OBJECTS = 100;
/**
 * Hard ceiling on dispute-evidence objects stored per dispute, INCLUDING
 * never-attached uploads (P2-428, run #247). The attach path counts evidence
 * entries (MAX_DISPUTE_ATTACHMENTS); this counts STORED OBJECTS under
 * `disputes/<disputeId>/` so a client that uploads without attaching cannot
 * accumulate unlimited storage on one dispute id.
 */
export const MAX_DISPUTE_UPLOAD_OBJECTS = 12;

/**
 * Managed dispute-attachment path: `/media/disputes/<disputeId>/<uploadId>.<ext>`
 * (run #244). Strict shape — uuid dispute id, [A-Za-z0-9_-] upload id, image ext.
 * Shared by StorageService.isManagedDisputePath and CreateDisputeDto so the
 * DTO-level 400 and the storage-level pin can never drift apart.
 */
export const DISPUTE_PATH_RE =
  /^\/media\/disputes\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9_-]{1,128}\.(jpg|png|webp)$/i;

/**
 * Managed chat-photo path: `/media/chat/<matchId>/<sha256>.<ext>` (P1-3 media
 * leg, run #275). Strict shape — uuid match id, 64-hex content-addressed
 * upload id (same idempotency property as dispute keys: a retried upload of
 * the same bytes lands on the same key), image ext only. Shared by
 * StorageService.isManagedChatPath, MediaService and SendMessageDto so the
 * DTO-level 400 and the storage-level pin can never drift apart.
 */
export const CHAT_PATH_RE =
  /^\/media\/chat\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{64}\.(jpg|png|webp)$/i;

/**
 * Managed DM-photo path: `/media/dm/<conversationId>/<sha256>.<ext>` (P2-482,
 * run #294). Same strict shape as CHAT_PATH_RE — uuid conversation id,
 * 64-hex content-addressed upload id, image ext only. Shared by
 * StorageService.isManagedDmPath, MediaService and SendMessageDto so the
 * DTO-level 400 and the storage-level pin can never drift apart. DM photos
 * use their OWN `dm/` prefix, NEVER `chat/`: the match-chat orphan reaper's
 * LEG B reaps chat/<matchId>/ prefixes whose MATCH row is gone, which would
 * delete DM photos whenever the conversation's originating match is purged.
 */
export const DM_PATH_RE =
  /^\/media\/dm\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{64}\.(jpg|png|webp)$/i;

/** Max evidence attachments per dispute submission (run #244). */
export const MAX_DISPUTE_ATTACHMENTS = 3;

/** Max DM-photo bytes per upload — same 3 MB ceiling as chat (P2-482, run #294). */
export const MAX_DM_BYTES = 3 * 1024 * 1024;

/** Abuse-cost ceiling: max stored objects per conversation prefix. */
export const MAX_DM_UPLOAD_OBJECTS = 100;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Sentinel error for "this storage surface has no env configured" (P2-385a,
 * run #217). The service↔media contract used to be matched by PROSE
 * (`msg.includes('venues bucket not configured')`) — a copy tweak silently
 * downgraded the typed 503 to a misleading 500. Both halves now throw this
 * class and media.service.ts maps it by instanceof.
 */
export class StorageNotConfiguredError extends Error {
  // 'chat' added (run #277, P2-485): putChatImage reports its own surface —
  // resolveSurface already routes /media/chat keys to surface 'chat', so the
  // constructor message stays accurate. 'dm' added (run #294, P2-482) the
  // same way for /media/dm keys.
  constructor(
    surface: 'venues' | 'avatars' | 'disputes' | 'chat' | 'dm',
  ) {
    super(`${surface} bucket not configured`);
    this.name = 'StorageNotConfiguredError';
  }
}

/**
 * P2-480 (run #276): a client-side upload REJECTION — the caller's bytes
 * are genuinely unacceptable for this surface (too large for the surface
 * cap, magic-byte sniff failed, per-surface object cap reached). Thrown
 * INSTEAD of bare `Error('...')` so consumers (MediaService and any future
 * uploader) can map it by instanceof + code — the prose-matching
 * `msg.includes(...)` form turned a copy tweak into a wrong 500 on the
 * venues surface once already (see StorageNotConfiguredError's block
 * comment for that incident).
 */
export class StorageUploadRejectedError extends Error {
  constructor(
    public readonly reason:
      | 'unsupported-type'
      | 'too-large'
      | 'surface-cap'
      | 'bad-request-input',
    message: string,
  ) {
    super(message);
    this.name = 'StorageUploadRejectedError';
  }
}

/**
 * Run #279 (Reviewer A): a prefix listing that can PROVE it saw every page
 * (listed=true) vs one that could not (listed=false — transport throw, a
 * non-OK page, or storage env unconfigured). The legacy `list*Objects`
 * methods keep their fail-open shape for the upload-cap/serve paths; the
 * orphan reapers consume the `*Checked` wrappers so a persistent storage
 * outage raises the tick-level signal instead of silently skipping forever
 * (the run-#276 "prefix list(s) failed" Sentry signal was DEAD code: the
 * old lister swallowed every error into `[]`, so `listed:false` could
 * never fire).
 */
export type StorageListing = {
  listed: boolean;
  objects: Array<{ key: string; uploadId: string; lastModified: Date | null }>;
};

/** Magic-byte sniffing — never trust the client-declared Content-Type. */
function sniffMime(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: "RIFF" .... "WEBP"
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export interface StoredObject {
  /** Path as stored in venues.images — also the public serve path. */
  path: string;
  bytes: number;
  mime: string;
}

@Injectable()
export class StorageService {
  private readonly endpoint: string; // http://127.0.0.1:8333
  private readonly bucket: string;
  private readonly avatarBucket: string;
  private readonly accessKey: string;
  private readonly secretKey: string;
  private readonly region: string;
  /** True when S3_ENDPOINT was EXPLICITLY set (the constructor default is a localhost convenience, not configuration). */
  private readonly endpointExplicit: boolean;
  /** First-occurrence guards so a misconfigured env warns once, not per photo read (P2-385c). Separate flags per surface+operation (PR-Agent r2: a shared flag permanently silenced the second message). */
  private warnedVenueServe = false;
  private warnedVenueDelete = false;
  private warnedAvatarServe = false;
  private warnedAvatarDelete = false;
  private warnedDisputeServe = false;
  // dm flags (P2-482, run #294) — separate flags per surface+operation.
  private warnedDmServe = false;
  private warnedDmDelete = false;
  private warnedDisputeDelete = false;
  private warnedChatServe = false;
  private warnedChatDelete = false;
  private readonly logger = new Logger(StorageService.name);

  constructor(config: ConfigService) {
    // Venues bucket is OPTIONAL at boot (P0 run #216): Render prod has no
    // SeaweedFS on the box (staging-only infra), so a mandatory boot check
    // crashed EVERY deploy of the media/storage promote (dep
    // dep-dbuu8d59fdbs73b14bo0, 2026-11-18 17:45Z: StorageModule is @Global,
    // the constructor throw killed Nest boot → Render update_failed → prod
    // stuck on the old build). Same posture as the avatars bucket below and
    // VAPID keys (notifications.service): misconfiguration surfaces at USE
    // time as a typed, recoverable failure instead of killing the whole API.
    this.endpoint = (config.get<string>('S3_ENDPOINT') ?? 'http://127.0.0.1:8333').replace(/\/+$/, '');
    const explicitEndpoint = config.get<string>('S3_ENDPOINT');
    this.endpointExplicit = typeof explicitEndpoint === 'string' && explicitEndpoint.length > 0;
    this.bucket = config.get<string>('S3_BUCKET_VENUES') ?? '';
    this.accessKey = config.get<string>('S3_ACCESS_KEY') ?? '';
    this.secretKey = config.get<string>('S3_SECRET_KEY') ?? '';
    this.region = config.get<string>('S3_REGION') ?? 'us-east-1';
    this.avatarBucket = config.get<string>('S3_BUCKET_AVATARS') ?? '';
  }

  /**
   * True when the venues bucket is configured (else venue-media routes 503).
   * P2-385b (run #217): an EXPLICIT S3_ENDPOINT counts too — bucket+creds
   * without an endpoint used to report configured and PUT against the
   * constructor's localhost default instead of degrading typed.
   */
  get venuesConfigured(): boolean {
    return (
      this.endpointExplicit &&
      this.bucket.length > 0 &&
      this.accessKey.length > 0 &&
      this.secretKey.length > 0
    );
  }

  /**
   * True when the avatars bucket is configured (else avatar routes 503).
   * P2-385b symmetry (PR-Agent r1, run #217): same explicit-endpoint + creds
   * rule as the venues half — the buckets share ONE endpoint/creds pair, so
   * bucket-only was the same vacuous-config failure mode.
   */
  get avatarConfigured(): boolean {
    return (
      this.endpointExplicit &&
      this.avatarBucket.length > 0 &&
      this.accessKey.length > 0 &&
      this.secretKey.length > 0
    );
  }

  /** True when the caller may serve from this module's bucket (path-prefix defense). */
  isManagedVenuePath(path: string): boolean {
    return (
      path.startsWith('/media/venues/') &&
      /^[A-Za-z0-9/._-]+$/.test(path.slice('/media/'.length)) &&
      !path.includes('..')
    );
  }

  /**
   * Store an uploaded venue image. Returns the canonical /media/venues/... path.
   * Throws StorageNotConfiguredError when storage env is absent (the caller
   * maps it to 503 — same contract as the avatars half below),
   * StorageUploadRejectedError('unsupported-type' | 'too-large') / storage PUT errors.
   */
  async putVenueImage(venueId: string, buf: Buffer, declaredMime: string | undefined): Promise<StoredObject> {
    if (!this.venuesConfigured) throw new StorageNotConfiguredError('venues');
    void declaredMime; // never trusted — magic bytes only (same rule as avatars)
    // Run #279 (Reviewer A): client-input conditions are typed rejections
    // (P2-485 pattern) — bare Error escaped as a 500 on a client mistake.
    if (!buf.length) throw new StorageUploadRejectedError('bad-request-input', 'empty body');
    if (buf.length > MAX_UPLOAD_BYTES)
      throw new StorageUploadRejectedError('too-large', `file too large (${MAX_UPLOAD_BYTES} byte cap)`);
    // Magic bytes ONLY (PR-Agent r1 run #170): a client-declared Content-Type
    // is never trusted — sniff failure = reject, so non-image bytes can never
    // be stored and served under an image/* content type. (multer's busboy
    // `fileSize` limit already aborts oversized bodies pre-buffer.)
    const mime = sniffMime(buf);
    if (!mime || !ALLOWED_MIME.has(mime))
      throw new StorageUploadRejectedError('unsupported-type', 'unsupported image type');

    const sha = createHash('sha256').update(buf).digest('hex');
    const ext = MIME_EXT[mime];
    const key = `venues/${venueId}/${sha}.${ext}`;
    const res = await this.sigv4Request('PUT', `/${this.bucket}/${key}`, buf, {
      'Content-Type': mime,
    });
    // A failed PUT must NOT return a path (run #170 live bug: an unsigned
    // x-amz-meta-* header made SeaweedFS reject the signature, and without
    // this check the API still answered 201 with a path to a nonexistent
    // object). Every x-amz-* header MUST be signed — never add extras here.
    if (res.status !== 200) {
      const detail = await res.text().catch(() => '');
      throw new Error(`storage PUT ${res.status}: ${detail.slice(0, 200)}`);
    }
    return { path: `/media/${key}`, bytes: buf.length, mime };
  }

  /** Fetch a managed object's bytes + content type (public serve route backing). */
  async getVenueImage(
    key: string,
  ): Promise<{ body: Buffer; contentType: string; length: number } | null> {
    if (!this.venuesConfigured) {
      // P2-385c (run #217): a misconfigured env must be OBSERVABLE — without
      // this, every venue photo read is indistinguishable from deletion.
      // First occurrence only (log + Sentry), then degrade to null (404).
      if (!this.warnedVenueServe) {
        this.warnedVenueServe = true;
        this.logger.warn(
          'Venue photo reads degrade to 404: storage env incomplete (S3_ENDPOINT/S3_BUCKET_VENUES/S3_ACCESS_KEY/S3_SECRET_KEY).',
        );
        Sentry.captureMessage('venue media serving degraded: storage env incomplete', {
          level: 'warning',
          tags: { scope: 'storage.degraded' },
        });
      }
      return null;
    }
    const s3key = key.replace(/^\/media\//, '');
    if (!s3key.startsWith('venues/') || s3key.includes('..')) return null;
    try {
      const res = await this.sigv4Request('GET', `/${this.bucket}/${s3key}`, null, {});
      if (res.status === 404) return null;
      if (res.status !== 200) throw new Error(`storage GET ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      return { body, contentType: res.headers.get('content-type') ?? 'application/octet-stream', length: body.length };
    } catch (err) {
      // PR-Agent r3 MINOR (run #170): a storage outage must not be invisible —
      // the serve route maps null → 404, so without this capture a SeaweedFS
      // failure looks like missing photos. Genuine 404s return before this.
      Sentry.captureException(err, { tags: { scope: 'media.serve' } });
      return null;
    }
  }

  /** Best-effort delete when an upload's venue record vanished mid-request. */
  async deleteVenueImage(path: string): Promise<void> {
    if (!this.venuesConfigured) {
      if (!this.warnedVenueDelete) {
        this.warnedVenueDelete = true;
        this.logger.warn(
          'Venue photo deletes no-op: storage env incomplete (S3_ENDPOINT/S3_BUCKET_VENUES/S3_ACCESS_KEY/S3_SECRET_KEY).',
        );
        Sentry.captureMessage('venue media deletion degraded: storage env incomplete', {
          level: 'warning',
          tags: { scope: 'storage.degraded' },
        });
      }
      return;
    }
    const s3key = path.replace(/^\/media\//, '');
    if (!s3key.startsWith('venues/') || s3key.includes('..')) return;
    try {
      await this.sigv4Request('DELETE', `/${this.bucket}/${s3key}`, null, {});
    } catch {
      // Orphan cleanup is best-effort; the object is unreferenced either way.
    }
  }

  // ── Avatars (P2-50, run #181) — second bucket, same zero-dep SigV4 client ──

  /** True when the caller may touch this module's avatar bucket (path-prefix defense). */
  isManagedAvatarPath(path: string): boolean {
    return (
      path.startsWith('/media/avatars/') &&
      /^[A-Za-z0-9/._-]+$/.test(path.slice('/media/'.length)) &&
      !path.includes('..')
    );
  }

  /**
   * Store an uploaded avatar. Returns the canonical /media/avatars/... path.
   * Throws StorageNotConfiguredError / StorageUploadRejectedError('unsupported-type' |
   * 'too-large') / storage PUT errors — the caller maps them.
   */
  async putAvatar(userId: string, buf: Buffer, declaredMime: string | undefined): Promise<StoredObject> {
    if (!this.avatarConfigured) throw new StorageNotConfiguredError('avatars');
    void declaredMime; // never trusted — magic bytes only (same rule as venues)
    // Run #279 (Reviewer A): typed rejection (P2-485 pattern) — bare Error
    // escaped as a 500 on a client mistake.
    if (!buf.length) throw new StorageUploadRejectedError('bad-request-input', 'empty body');
    if (buf.length > MAX_AVATAR_BYTES)
      throw new StorageUploadRejectedError('too-large', `file too large (${MAX_AVATAR_BYTES} byte cap)`);
    const mime = sniffMime(buf);
    if (!mime || !ALLOWED_MIME.has(mime))
      throw new StorageUploadRejectedError('unsupported-type', 'unsupported image type');

    const sha = createHash('sha256').update(buf).digest('hex');
    const ext = MIME_EXT[mime];
    const key = `avatars/${userId}/${sha}.${ext}`;
    const res = await this.sigv4Request('PUT', `/${this.avatarBucket}/${key}`, buf, {
      'Content-Type': mime,
    });
    if (res.status !== 200) {
      const detail = await res.text().catch(() => '');
      throw new Error(`storage PUT ${res.status}: ${detail.slice(0, 200)}`);
    }
    return { path: `/media/${key}`, bytes: buf.length, mime };
  }

  /** Fetch a managed avatar's bytes (public serve route backing; avatar-bucket-pinned). */
  async getAvatar(
    key: string,
  ): Promise<{ body: Buffer; contentType: string; length: number } | null> {
    if (!this.avatarConfigured) {
      if (!this.warnedAvatarServe) {
        this.warnedAvatarServe = true;
        this.logger.warn(
          'Avatar reads degrade to 404: storage env incomplete (S3_ENDPOINT/S3_BUCKET_AVATARS/S3_ACCESS_KEY/S3_SECRET_KEY).',
        );
        Sentry.captureMessage('avatar serving degraded: storage env incomplete', {
          level: 'warning',
          tags: { scope: 'storage.degraded' },
        });
      }
      return null;
    }
    const s3key = key.replace(/^\/media\//, '');
    if (!s3key.startsWith('avatars/') || s3key.includes('..')) return null;
    try {
      const res = await this.sigv4Request('GET', `/${this.avatarBucket}/${s3key}`, null, {});
      if (res.status === 404) return null;
      if (res.status !== 200) throw new Error(`storage GET ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      return { body, contentType: res.headers.get('content-type') ?? 'application/octet-stream', length: body.length };
    } catch (err) {
      Sentry.captureException(err, { tags: { scope: 'media.avatarServe' } });
      return null;
    }
  }

  /** Best-effort delete of a PREVIOUS avatar object (same-user prefix enforced upstream). */
  async deleteAvatar(path: string): Promise<void> {
    if (!this.avatarConfigured) {
      if (!this.warnedAvatarDelete) {
        this.warnedAvatarDelete = true;
        this.logger.warn(
          'Avatar deletes no-op: storage env incomplete (S3_ENDPOINT/S3_BUCKET_AVATARS/S3_ACCESS_KEY/S3_SECRET_KEY).',
        );
        Sentry.captureMessage('avatar deletion degraded: storage env incomplete', {
          level: 'warning',
          tags: { scope: 'storage.degraded' },
        });
      }
      return;
    }
    const s3key = path.replace(/^\/media\//, '');
    if (!s3key.startsWith('avatars/') || s3key.includes('..')) return;
    try {
      await this.sigv4Request('DELETE', `/${this.avatarBucket}/${s3key}`, null, {});
    } catch {
      // Orphan cleanup is best-effort.
    }
  }

  // ── Dispute attachments (run #244) — venues bucket, `disputes/` key prefix ──
  //
  // Decision (run #244 Gate 2): no new bucket — dispute evidence lives in the
  // EXISTING venues bucket under the `disputes/<disputeId>/` prefix. Bucket
  // pinning is by PATH PREFIX: resolveManagedObject maps each managed prefix
  // to exactly one bucket, and the dispute getter/deleter refuse anything that
  // does not resolve to the `disputes` surface — a /media/disputes key can
  // never read a venues/ object (or an avatar) and vice versa.

  /** Bucket + S3 key for a managed path, or null when the prefix is not one this module owns. */
  resolveManagedObject(
    path: string,
  ): { bucket: string; key: string; surface: 'venues' | 'avatars' | 'disputes' | 'chat' | 'dm' } | null {
    if (typeof path !== 'string' || path.includes('..')) return null;
    if (this.isManagedChatPath(path)) {
      return { bucket: this.bucket, key: path.slice('/media/'.length), surface: 'chat' };
    }
    if (this.isManagedDmPath(path)) {
      return { bucket: this.bucket, key: path.slice('/media/'.length), surface: 'dm' };
    }
    if (this.isManagedDisputePath(path)) {
      return { bucket: this.bucket, key: path.slice('/media/'.length), surface: 'disputes' };
    }
    if (this.isManagedVenuePath(path)) {
      return { bucket: this.bucket, key: path.slice('/media/'.length), surface: 'venues' };
    }
    if (this.isManagedAvatarPath(path)) {
      return { bucket: this.avatarBucket, key: path.slice('/media/'.length), surface: 'avatars' };
    }
    return null;
  }

  /** True when the path is a managed dispute-attachment path (strict shape, no traversal). */
  isManagedDisputePath(path: string): boolean {
    return typeof path === 'string' && !path.includes('..') && DISPUTE_PATH_RE.test(path);
  }

  /**
   * Store a dispute evidence image. Returns the canonical
   * /media/disputes/<disputeId>/<uploadId>.<ext> path. Same error contract as
   * putVenueImage/putAvatar: StorageNotConfiguredError when env is absent,
   * StorageUploadRejectedError('unsupported-type' | 'too-large') / PUT errors.
   */
  async putDisputeAttachment(disputeId: string, buf: Buffer, declaredMime: string | undefined): Promise<StoredObject> {
    if (!this.venuesConfigured) throw new StorageNotConfiguredError('disputes');
    void declaredMime; // never trusted — magic bytes only
    // Run #279 (Reviewer A): client-input conditions are typed rejections
    // (P2-485 pattern) — bare Error escaped as a 500 on a client mistake.
    if (!UUID_RE.test(disputeId))
      throw new StorageUploadRejectedError('bad-request-input', 'invalid dispute id');
    if (!buf.length) throw new StorageUploadRejectedError('bad-request-input', 'empty body');
    if (buf.length > MAX_DISPUTE_BYTES)
      throw new StorageUploadRejectedError('too-large', `file too large (${MAX_DISPUTE_BYTES} byte cap)`);
    const mime = sniffMime(buf);
    if (!mime || !ALLOWED_MIME.has(mime))
      throw new StorageUploadRejectedError('unsupported-type', 'unsupported image type');

    // uploadId = content hash — immutable, and a retried upload of the same
    // file lands on the same key instead of duplicating the object.
    const uploadId = createHash('sha256').update(buf).digest('hex');
    const key = `disputes/${disputeId.toLowerCase()}/${uploadId}.${MIME_EXT[mime]}`;

    // P2-428 (run #247): cap STORED OBJECTS per dispute (attach entries are
    // capped separately at MAX_DISPUTE_ATTACHMENTS — uploads without attach
    // would otherwise accumulate unbounded storage on one dispute id). The
    // PUT is refused when the prefix already holds the ceiling; identical
    // content is idempotent (same sha256 key → the PUT replaces the same
    // object, never growing the count). LIST-then-PUT is deliberately NON-
    // atomic (PR-Agent r3 MINOR): concurrent uploads can race past the
    // ceiling by a small factor — the SAME accepted trade-off as the
    // venue-images cap (run #170, documented) — while the attach path (row
    // lock, ≤3 entries) and the terminal-dispute reaper bound the real
    // accumulation; an atomic ceiling would need a distributed lock on the
    // list endpoint, not worth it for an abuse-cost guard.
    const existing = await this.listDisputeAttachmentKeys(disputeId);
    if (!existing.includes(uploadId) && existing.length >= MAX_DISPUTE_UPLOAD_OBJECTS) {
      throw new StorageUploadRejectedError(
        'surface-cap',
        `dispute upload cap reached (${MAX_DISPUTE_UPLOAD_OBJECTS} objects)`,
      );
    }

    const res = await this.sigv4Request('PUT', `/${this.bucket}/${key}`, buf, {
      'Content-Type': mime,
    });
    if (res.status !== 200) {
      const detail = await res.text().catch(() => '');
      throw new Error(`storage PUT ${res.status}: ${detail.slice(0, 200)}`);
    }
    return { path: `/media/${key}`, bytes: buf.length, mime };
  }

  /**
   * List stored objects under a `disputes/...` key prefix
   * (`disputes/<disputeId>/<sha256>.<ext>`). S3 ListObjectsV2, paginated,
   * best-effort: any listing error returns [] so the upload cap can NEVER
   * block an upload because the list endpoint hiccuped (fail-open by design —
   * the attach path cap and the daily reaper remain the correctness owners).
   *
   * The raw S3 LIST verb is NOT in sigv4Request's method union, so the list
   * call reuses the signing core with 'GET' + a pre-encoded canonical query —
   * equivalent SigV4 output (the verb enters the canonical request only).
   * P2-428, run #247.
   */
  /**
   * Shared prefix lister (run #279 refactor of the P2-428/P2-479 listers).
   *
   * The raw S3 LIST verb is NOT in sigv4Request's method union, so the list
   * call reuses the signing core with 'GET' + a pre-encoded canonical query —
   * equivalent SigV4 output (the verb enters the canonical request only).
   * P2-428, run #247.
   *
   * Returns `{ listed, objects }` (run #279, Reviewer A): `listed` is FALSE
   * when storage env is unconfigured, the transport throws, or ANY page
   * answers non-OK — the pre-refactor code silently `break`-ed to partial
   * rows on `!res.ok`, which the reapers cannot distinguish from a clean
   * empty bucket. Callers that need the proof use the `*Checked` wrappers;
   * the legacy `list*Objects` methods keep the fail-open contract (docstring
   * below) for the upload-cap and serve paths.
   */
  private async listObjectsRaw(
    prefix: string,
    kind: 'disputes' | 'chat' | 'dm',
  ): Promise<StorageListing> {
    if (!this.venuesConfigured) return { listed: false, objects: [] };
    if (!prefix.startsWith(`${kind}/`)) return { listed: false, objects: [] };
    const out: Array<{ key: string; uploadId: string; lastModified: Date | null }> = [];
    let token: string | null = null;
    let listed = true;
    try {
      do {
        // SigV4 REQUIRES canonical query params sorted by encoded key name —
        // continuation-token < list-type < prefix (PR-Agent r1, run #247:
        // an unsorted query re-derives a different canonical request from
        // page 2 on and would 403 SignatureDoesNotMatch → silently
        // truncated lists). The SENT string IS the canonical string.
        const listQ = token
          ? `continuation-token=${encodeURIComponent(token)}&list-type=2&prefix=${encodeURIComponent(prefix)}`
          : `list-type=2&prefix=${encodeURIComponent(prefix)}`;
        const res = await this.sigv4Request(
          'GET' as const,
          `/${this.bucket}?${listQ}`,
          null,
          {},
          listQ,
        );
        if (!res.ok) {
          // Run #279: a non-OK page is a listing failure, not a short read —
          // the old `break` handed the reaper a silently truncated list.
          listed = false;
          break;
        }
        const xml = await res.text();
        // Parse per-<Contents> block — the page holds one LastModified PER key.
        for (const c of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const block = c[1];
          const key = /<Key>([^<]+)<\/Key>/.exec(block)?.[1];
          if (!key || !key.startsWith(prefix)) continue;
          const base = key.slice(prefix.length);
          const dot = base.lastIndexOf('.');
          const uploadId = dot > 0 ? base.slice(0, dot) : base;
          const lm = /<LastModified>([^<]+)<\/LastModified>/.exec(block)?.[1] ?? null;
          out.push({ key, uploadId, lastModified: lm ? new Date(lm) : null });
        }
        token = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] ?? null;
        if (out.length > 10_000) {
          // Run #279 (PR-Agent r1 M3): a guard-truncated list is NOT proved
          // complete — Checked callers must see listed:false (LEG B candidate
          // enumeration may under-select, but it must never claim a full read).
          listed = false;
          break; // paranoid loop guard
        }
      } while (token);
    } catch {
      listed = false; // transport failure — NOT a clean empty listing
    }
    return { listed, objects: listed ? out : [] };
  }

  /**
   * Fail-open dispute listing for the UPLOAD cap path (P2-428): a storage
   * list hiccup can never block an upload (the DB-level unique index and
   * the attach-path cap stay the correctness owners). The orphan reaper
   * must NOT use this — it takes `listDisputeObjectsChecked`.
   */
  async listDisputeObjects(
    prefix: string,
  ): Promise<Array<{ key: string; uploadId: string; lastModified: Date | null }>> {
    return (await this.listObjectsRaw(prefix, 'disputes')).objects;
  }

  /**
   * Checked variant (run #279): reports whether the listing PROVED
   * complete. The orphan dispute reaper skips a prefix when
   * `listed:false` — deleting from a partially-read bucket would be a
   * silent data loss, and skipping-with-signal beats silent-skipping.
   */
  async listDisputeObjectsChecked(prefix: string): Promise<StorageListing> {
    return this.listObjectsRaw(prefix, 'disputes');
  }

  /**
   * Fail-open chat listing for the upload-cap counter and serve paths
   * (P1-3): the same contract as `listDisputeObjects`. The orphan chat
   * reaper must NOT use this — it takes `listChatObjectsChecked`.
   */
  async listChatObjects(
    prefix: string,
  ): Promise<Array<{ key: string; uploadId: string; lastModified: Date | null }>> {
    return (await this.listObjectsRaw(prefix, 'chat')).objects;
  }

  /**
   * Checked variant (run #279): same shape/contract as
   * `listDisputeObjectsChecked` for the chat orphan reaper.
   */
  async listChatObjectsChecked(prefix: string): Promise<StorageListing> {
    return this.listObjectsRaw(prefix, 'chat');
  }

  /** Stored-object upload ids for one dispute (the upload cap's counter). */
  async listDisputeAttachmentKeys(disputeId: string): Promise<string[]> {
    if (!UUID_RE.test(disputeId)) return [];
    const objects = await this.listDisputeObjects(`disputes/${disputeId.toLowerCase()}/`);
    return objects.map((o) => o.uploadId);
  }

  /** Fetch a managed dispute attachment (auth-gated serve route backing; prefix-pinned). */
  async getDisputeAttachment(
    path: string,
  ): Promise<{ body: Buffer; contentType: string; length: number } | null> {
    if (!this.venuesConfigured) {
      if (!this.warnedDisputeServe) {
        this.warnedDisputeServe = true;
        this.logger.warn(
          'Dispute attachment reads degrade to 404: storage env incomplete (S3_ENDPOINT/S3_BUCKET_VENUES/S3_ACCESS_KEY/S3_SECRET_KEY).',
        );
        Sentry.captureMessage('dispute attachment serving degraded: storage env incomplete', {
          level: 'warning',
          tags: { scope: 'storage.degraded' },
        });
      }
      return null;
    }
    const resolved = this.resolveManagedObject(path);
    if (!resolved || resolved.surface !== 'disputes') return null;
    try {
      const res = await this.sigv4Request('GET', `/${resolved.bucket}/${resolved.key}`, null, {});
      if (res.status === 404) return null;
      if (res.status !== 200) throw new Error(`storage GET ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      return { body, contentType: res.headers.get('content-type') ?? 'application/octet-stream', length: body.length };
    } catch (err) {
      Sentry.captureException(err, { tags: { scope: 'media.disputeServe' } });
      return null;
    }
  }

  /** Best-effort delete when an upload's dispute vanished mid-request (prefix-pinned). */
  async deleteDisputeAttachment(path: string): Promise<void> {
    if (!this.venuesConfigured) {
      this.warnDeleteDegraded();
      return;
    }
    const resolved = this.resolveManagedObject(path);
    if (!resolved || resolved.surface !== 'disputes') return;
    try {
      await this.sigv4Request('DELETE', `/${resolved.bucket}/${resolved.key}`, null, {});
    } catch {
      // Orphan cleanup is best-effort.
    }
  }

  // ── Match-chat photos (P1-3 media leg, run #275) — venues bucket,
  //    `chat/<matchId>/` key prefix. Same decision as run #244's dispute
  //    surface: NO new bucket — bucket pinning is by PATH PREFIX via
  //    resolveManagedObject, and every chat getter/deleter refuses anything
  //    that does not resolve to the `chat` surface (a /media/chat key can
  //    never read a venues/, avatars/ or disputes/ object, and vice versa).

  /** True when the path is a managed chat-photo path (strict shape, no traversal). */
  isManagedChatPath(path: string): boolean {
    return typeof path === 'string' && !path.includes('..') && CHAT_PATH_RE.test(path);
  }

  /**
   * Store a match-chat image. Returns the canonical /media/chat/... path.
   * Keys are CONTENT-ADDRESSED (sha256): a retried upload of the same bytes
   * PUTs the same object — idempotent by construction. Throws
   * StorageNotConfiguredError / StorageUploadRejectedError('unsupported-type' |
   * 'too-large' | 'surface-cap' | 'bad-request-input') / storage PUT errors —
   * same contract as every other put* on this class (P2-485, run #277: the
   * matchId/body guards are typed rejections, not bare Errors — bare throws
   * here escaped as 500s on a client-input condition).
   */
  async putChatImage(matchId: string, buf: Buffer, declaredMime: string | undefined): Promise<StoredObject> {
    if (!this.venuesConfigured) throw new StorageNotConfiguredError('chat');
    void declaredMime; // never trusted — magic bytes only
    if (!UUID_RE.test(matchId))
      throw new StorageUploadRejectedError('bad-request-input', 'invalid match id');
    if (!buf.length) throw new StorageUploadRejectedError('bad-request-input', 'empty body');
    if (buf.length > MAX_CHAT_BYTES)
      throw new StorageUploadRejectedError('too-large', `file too large (${MAX_CHAT_BYTES} byte cap)`);
    const mime = sniffMime(buf);
    if (!mime || !ALLOWED_MIME.has(mime))
      throw new StorageUploadRejectedError('unsupported-type', 'unsupported image type');

    const uploadId = createHash('sha256').update(buf).digest('hex');
    const key = `chat/${matchId.toLowerCase()}/${uploadId}.${MIME_EXT[mime]}`;

    // Abuse-cost ceiling (P2-428 pattern, run #247): the PUT is refused when
    // the prefix already holds the ceiling; identical content is idempotent
    // (same sha256 key → the PUT replaces the same object). LIST-then-PUT is
    // deliberately NON-atomic — the same accepted trade-off documented on
    // the dispute surface — while the chat-closed guard bounds a match's
    // posting window in time and the idempotent message send (unique index
    // on client_message_id) bounds duplicate sends at the DB layer.
    const existing = await this.listChatObjectIds(matchId);
    if (!existing.includes(uploadId) && existing.length >= MAX_CHAT_UPLOAD_OBJECTS) {
      throw new StorageUploadRejectedError(
        'surface-cap',
        `chat upload cap reached (${MAX_CHAT_UPLOAD_OBJECTS} objects)`,
      );
    }

    const res = await this.sigv4Request('PUT', `/${this.bucket}/${key}`, buf, {
      'Content-Type': mime,
    });
    if (res.status !== 200) {
      const detail = await res.text().catch(() => '');
      throw new Error(`storage PUT ${res.status}: ${detail.slice(0, 200)}`);
    }
    return { path: `/media/${key}`, bytes: buf.length, mime };
  }

  /** Stored-object upload ids for one match (the upload cap's counter). */
  async listChatObjectIds(matchId: string): Promise<string[]> {
    if (!UUID_RE.test(matchId)) return [];
    const objects = await this.listChatObjects(`chat/${matchId.toLowerCase()}/`);
    return objects.map((o) => o.uploadId);
  }

  /** Fetch a managed chat image (member-gated serve route backing; prefix-pinned). */
  async getChatImage(
    path: string,
  ): Promise<{ body: Buffer; contentType: string; length: number } | null> {
    if (!this.venuesConfigured) {
      if (!this.warnedChatServe) {
        this.warnedChatServe = true;
        this.logger.warn(
          'Chat image reads degrade to 404: storage env incomplete (S3_ENDPOINT/S3_BUCKET_VENUES/S3_ACCESS_KEY/S3_SECRET_KEY).',
        );
        Sentry.captureMessage('chat media serving degraded: storage env incomplete', {
          level: 'warning',
          tags: { scope: 'storage.degraded' },
        });
      }
      return null;
    }
    const resolved = this.resolveManagedObject(path);
    if (!resolved || resolved.surface !== 'chat') return null;
    try {
      const res = await this.sigv4Request('GET', `/${resolved.bucket}/${resolved.key}`, null, {});
      if (res.status === 404) return null;
      if (res.status !== 200) throw new Error(`storage GET ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      return { body, contentType: res.headers.get('content-type') ?? 'application/octet-stream', length: body.length };
    } catch (err) {
      Sentry.captureException(err, { tags: { scope: 'media.chatServe' } });
      return null;
    }
  }

  /** Best-effort delete of one chat image (prefix-pinned; orphan cleanup only). */
  async deleteChatImage(path: string): Promise<void> {
    if (!this.venuesConfigured) {
      this.warnChatDeleteDegraded();
      return;
    }
    const resolved = this.resolveManagedObject(path);
    if (!resolved || resolved.surface !== 'chat') return;
    try {
      await this.sigv4Request('DELETE', `/${resolved.bucket}/${resolved.key}`, null, {});
    } catch {
      // Orphan cleanup is best-effort.
    }
  }

  /** Shared degraded-mode warn (once) for chat deletes. */
  private warnChatDeleteDegraded(): void {
    if (this.warnedChatDelete) return;
    this.warnedChatDelete = true;
    this.logger.warn(
      'Chat image deletes no-op: storage env incomplete (S3_ENDPOINT/S3_BUCKET_VENUES/S3_ACCESS_KEY/S3_SECRET_KEY).',
    );
    Sentry.captureMessage('chat media deletion degraded: storage env incomplete', {
      level: 'warning',
      tags: { scope: 'storage.degraded' },
    });
  }

  // ── DM (personal-message) photos (P2-482, run #294) — venues bucket,
  //    `dm/<conversationId>/` key prefix. Same bucket/prefix-pinning decision
  //    as the chat surface (NO new bucket; resolveManagedObject routes
  //    /media/dm keys to surface 'dm'; a /media/dm key can never read a
  //    venues/, avatars/, disputes/ or chat/ object, and vice versa). DM
  //    photos deliberately do NOT live under `chat/` — see DM_PATH_RE.

  /** True when the path is a managed DM-photo path (strict shape, no traversal). */
  isManagedDmPath(path: string): boolean {
    return typeof path === 'string' && !path.includes('..') && DM_PATH_RE.test(path);
  }

  /**
   * Store a DM image. Returns the canonical /media/dm/... path.
   * Content-addressed sha256 keys (retry-idempotent PUT, same as chat);
   * typed rejections identical to putChatImage (P2-485 contract);
   * per-conversation surface-cap at MAX_DM_UPLOAD_OBJECTS.
   */
  async putDmImage(
    conversationId: string,
    buf: Buffer,
    declaredMime: string | undefined,
  ): Promise<StoredObject> {
    if (!this.venuesConfigured) throw new StorageNotConfiguredError('dm');
    void declaredMime; // never trusted — magic bytes only
    if (!UUID_RE.test(conversationId))
      throw new StorageUploadRejectedError('bad-request-input', 'invalid conversation id');
    if (!buf.length) throw new StorageUploadRejectedError('bad-request-input', 'empty body');
    if (buf.length > MAX_DM_BYTES)
      throw new StorageUploadRejectedError('too-large', `file too large (${MAX_DM_BYTES} byte cap)`);
    const mime = sniffMime(buf);
    if (!mime || !ALLOWED_MIME.has(mime))
      throw new StorageUploadRejectedError('unsupported-type', 'unsupported image type');

    const uploadId = createHash('sha256').update(buf).digest('hex');
    const key = `dm/${conversationId.toLowerCase()}/${uploadId}.${MIME_EXT[mime]}`;

    // Abuse-cost ceiling — LIST-then-PUT is non-atomic by the same accepted
    // trade-off as chat (participant gate + idempotent message send bound it).
    const existing = await this.listDmObjectIds(conversationId);
    if (!existing.includes(uploadId) && existing.length >= MAX_DM_UPLOAD_OBJECTS) {
      throw new StorageUploadRejectedError(
        'surface-cap',
        `dm upload cap reached (${MAX_DM_UPLOAD_OBJECTS} objects)`,
      );
    }

    const res = await this.sigv4Request('PUT', `/${this.bucket}/${key}`, buf, {
      'Content-Type': mime,
    });
    if (res.status !== 200) {
      const detail = await res.text().catch(() => '');
      throw new Error(`storage PUT ${res.status}: ${detail.slice(0, 200)}`);
    }
    return { path: `/media/${key}`, bytes: buf.length, mime };
  }

  /** Stored-object upload ids for one conversation (the upload cap's counter). */
  async listDmObjectIds(conversationId: string): Promise<string[]> {
    if (!UUID_RE.test(conversationId)) return [];
    const objects = await this.listDmObjects(`dm/${conversationId.toLowerCase()}/`);
    return objects.map((o) => o.uploadId);
  }

  /**
   * Checked listing (run-#279 contract) — the DM orphan reaper must use THIS,
   * never the fail-open lister (an outage is not an empty bucket).
   */
  async listDmObjectsChecked(prefix: string): Promise<StorageListing> {
    return this.listObjectsRaw(prefix, 'dm');
  }

  private async listDmObjects(
    prefix: string,
  ): Promise<Array<{ key: string; uploadId: string; lastModified: Date | null }>> {
    return (await this.listObjectsRaw(prefix, 'dm')).objects;
  }

  /** Fetch a managed DM image (participant-gated serve route backing; prefix-pinned). */
  async getDmImage(
    path: string,
  ): Promise<{ body: Buffer; contentType: string; length: number } | null> {
    if (!this.venuesConfigured) {
      if (!this.warnedDmServe) {
        this.warnedDmServe = true;
        this.logger.warn(
          'DM image reads degrade to 404: storage env incomplete (S3_ENDPOINT/S3_BUCKET_VENUES/S3_ACCESS_KEY/S3_SECRET_KEY).',
        );
        Sentry.captureMessage('dm media serving degraded: storage env incomplete', {
          level: 'warning',
          tags: { scope: 'storage.degraded' },
        });
      }
      return null;
    }
    const resolved = this.resolveManagedObject(path);
    if (!resolved || resolved.surface !== 'dm') return null;
    try {
      const res = await this.sigv4Request('GET', `/${resolved.bucket}/${resolved.key}`, null, {});
      if (res.status === 404) return null;
      if (res.status !== 200) throw new Error(`storage GET ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      return { body, contentType: res.headers.get('content-type') ?? 'application/octet-stream', length: body.length };
    } catch (err) {
      Sentry.captureException(err, { tags: { scope: 'storage.dmServe' } });
      return null;
    }
  }

  /** Best-effort delete of one DM image (prefix-pinned; orphan cleanup only). */
  async deleteDmImage(path: string): Promise<void> {
    if (!this.venuesConfigured) {
      this.warnDmDeleteDegraded();
      return;
    }
    const resolved = this.resolveManagedObject(path);
    if (!resolved || resolved.surface !== 'dm') return;
    try {
      await this.sigv4Request('DELETE', `/${resolved.bucket}/${resolved.key}`, null, {});
    } catch {
      // Orphan cleanup is best-effort.
    }
  }

  /** Shared degraded-mode warn (once) for DM deletes. */
  private warnDmDeleteDegraded(): void {
    if (this.warnedDmDelete) return;
    this.warnedDmDelete = true;
    this.logger.warn(
      'DM image deletes no-op: storage env incomplete (S3_ENDPOINT/S3_BUCKET_VENUES/S3_ACCESS_KEY/S3_SECRET_KEY).',
    );
    Sentry.captureMessage('dm media deletion degraded: storage env incomplete', {
      level: 'warning',
      tags: { scope: 'storage.degraded' },
    });
  }

  /**
   * P2-432 (run #248): delete ONE stored dispute upload keyed by (disputeId,
   * uploadId) — the caller (MediaService.deleteDisputeUpload) has already
   * proven the object exists and is unattached. Strict key shape
   * `disputes/<disputeId>/<uploadId>.<ext>`: the extension is resolved from
   * the LIST result (never guessed), so a wrong uploadId can never address
   * another object; id-based (not path-based) unlike deleteDisputeAttachment.
   * Storage-outage/list-error → removed:false; the CALLER maps that to 404
   * (deliberate: the object is id-addressed, so "not found" is honest for
   * both an unknown id and a transient storage miss — the reporter retries
   * via the sheet's Refresh; PR-Agent r2 MINOR doc/code fix, run #248).
   */
  async deleteDisputeUpload(
  disputeId: string,
  uploadId: string,
  ): Promise<{ removed: boolean }> {
    if (!this.venuesConfigured) {
      this.warnDeleteDegraded();
      return { removed: false };
    }
    if (!UUID_RE.test(disputeId) || !/^[0-9a-f]{64}$/i.test(uploadId)) return { removed: false };
    const prefix = `disputes/${disputeId.toLowerCase()}/`;
    const objects = await this.listDisputeObjects(prefix);
    const target = objects.find((o) => o.uploadId === uploadId);
    if (!target) return { removed: false };
    if (!target.key.startsWith(prefix) || !target.key.includes(`/${uploadId}.`)) {
      return { removed: false }; // defense-in-depth: key must address exactly this upload
    }
    try {
      const res = await this.sigv4Request('DELETE', `/${this.bucket}/${target.key}`, null, {});
      return { removed: res.status === 200 || res.status === 204 };
    } catch {
      return { removed: false };
    }
  }

  /** Shared degraded-mode warn (once) for both delete paths. */
  private warnDeleteDegraded(): void {
    if (this.warnedDisputeDelete) return;
    this.warnedDisputeDelete = true;
    this.logger.warn(
      'Dispute attachment deletes no-op: storage env incomplete (S3_ENDPOINT/S3_BUCKET_VENUES/S3_ACCESS_KEY/S3_SECRET_KEY).',
    );
    Sentry.captureMessage('dispute attachment deletion degraded: storage env incomplete', {
      level: 'warning',
      tags: { scope: 'storage.degraded' },
    });
  }

  /** Signed request against the SeaweedFS S3 gateway. */
  private async sigv4Request(
    method: 'PUT' | 'GET' | 'DELETE',
    pathAndQuery: string,
    body: Buffer | null,
    extraHeaders: Record<string, string>,
    canonicalQuery = '',
  ): Promise<Response> {
    const url = new URL(this.endpoint + pathAndQuery);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''); // YYYYMMDDTHHMMSSZ
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = createHash('sha256').update(body ?? Buffer.alloc(0)).digest('hex');

    const host = url.host;
    const canonicalHeaders =
      `content-type:${extraHeaders['Content-Type'] ?? 'application/octet-stream'}\n` +
      `host:${host}\n` +
      `x-amz-content-sha256:${payloadHash}\n` +
      `x-amz-date:${amzDate}\n`;
    const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';

    const canonicalRequest = [
      method,
      url.pathname,
      canonicalQuery, // '' for PUT/GET/DELETE object; pre-encoded list query for LIST
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n');

    const kDate = createHmac('sha256', `AWS4${this.secretKey}`).update(dateStamp).digest();
    const kRegion = createHmac('sha256', kDate).update(this.region).digest();
    const kService = createHmac('sha256', kRegion).update('s3').digest();
    const kSigning = createHmac('sha256', kService).update('aws4_request').digest();
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    const headers: Record<string, string> = {
      ...extraHeaders,
      Host: host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization:
        `AWS4-HMAC-SHA256 Credential=${this.accessKey}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
    // The canonical form ALWAYS signs content-type — the actual request must
    // SEND whatever was signed, or SeaweedFS computes a different canonical
    // request and rejects with SignatureDoesNotMatch (run #170: GET signed
    // octet-stream but sent none → every serve probe 404'd).
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/octet-stream';

    return fetch(url, { method, headers, body: body ? new Uint8Array(body) : undefined });
  }
}

/** Unused today; kept for the future presign leg (public-upload phase). */
export function newUploadId(): string {
  return randomUUID();
}
