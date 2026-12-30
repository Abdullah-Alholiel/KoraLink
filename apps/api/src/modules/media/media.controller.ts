import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtCookieAuthGuard } from '../../common/guards/jwt-cookie-auth.guard';
import { MAX_DISPUTE_BYTES, MAX_UPLOAD_BYTES, MAX_CHAT_BYTES, MAX_DM_BYTES } from '../../common/storage/storage.service';
import { MediaService } from './media.service';

/** PR-Agent r3 MINOR (run #170): a malformed venueId must 400, not reach a Drizzle eq() (PG cast error = 500). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Media routes (P1-38 first leg, run #170).
 *
 * POST /media/venues?venueId=… — upload a venue photo (auth; owner-or-admin;
 *   ≤5MB jpeg/png/webp enforced by magic-byte sniffing; 10/min throttle).
 *   The canonical path is APPENDED to venues.images server-side — the venue
 *   row is the source of truth (a crashed client can't orphan an image).
 * GET /media/venues/* — PUBLIC serve of one stored image (immutable cache;
 *   bucket-pinned inside StorageService so only koralink-venues objects are
 *   reachable; 404 unknown key; nosniff).
 */
@Controller('media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Post('venues')
  @UseGuards(JwtCookieAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  // PR-Agent r1 (run #170): without `limits`, multer buffers the WHOLE body in
  // memory before any size check runs — an authenticated user could exhaust
  // API memory with an oversized multipart body. fileSize aborts the stream
  // at 5 MB (busboy-level, pre-buffer); files=1 pins the single-file shape.
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  uploadVenueImage(
    @CurrentUser() user: { sub: string; role: string },
    @UploadedFile() file: Express.Multer['File'] | undefined,
    @Query('venueId') venueId: string,
  ) {
    if (!venueId || !UUID_RE.test(venueId)) {
      throw new BadRequestException('venueId must be a valid venue id.');
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    return this.media.uploadVenueImage(user.sub, user.role, venueId, {
      buffer: file.buffer,
      size: file.size,
      mimetype: file.mimetype,
    });
  }

  // Express 4 / path-to-regexp v0 (Nest 10): a bare `*` wildcard puts the
  // whole tail in req.params[0] — the named `*path` form only works on
  // Express 5 (probed live 2026-10-27: `*path` mapped but never matched).
  // PR-Agent r9 (run #171): the GET is a byte-streaming proxy read against
  // SeaweedFS (up to 5 MB per hit) — the global 60/min APP_GUARD alone is
  // too loose for unauthenticated bandwidth amplification; images are
  // immutable + browser-cached (1y), so 60/min/IP costs real users nothing.
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Get('venues/*')
  async serveVenueImage(@Param() params: Record<string, string>, @Res() res: Response): Promise<void> {
    const tail = params['0'] ?? '';
    // PR-Agent r3 MINORs (run #170): scope decodeURIComponent (a stray % would
    // throw URIError → 500); reject `..` traversal + pin to the path charset.
    let key: string;
    try {
      key = decodeURIComponent(tail);
    } catch {
      throw new BadRequestException('Bad image path encoding.');
    }
    if (!key || key.includes('..') || !/^[A-Za-z0-9/._-]+$/.test(key)) {
      throw new BadRequestException('Bad image path.');
    }
    // key = "<venueId>/<sha>.<ext>" — the /media/venues prefix is consumed by
    // the route itself (Express 4 wildcard = params[0] tail only).
    const img = await this.media.serveVenueImage(key);
    if (!img) {
      res.status(404).json({ message: 'Image not found.' });
      return;
    }
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(img.body);
  }

  // ── GET /media/avatars/* — PUBLIC avatar serve (P2-50, run #181) ──────────
  // Mirrors the venues serve: immutable 1y cache, nosniff, avatar-bucket-pinned
  // inside StorageService (a /media/avatars key can never read the venues
  // bucket or vice versa). 60/min/IP — avatars render in lists, so the cap
  // must tolerate feed-level fan-out.
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Get('avatars/*')
  async serveAvatar(@Param() params: Record<string, string>, @Res() res: Response): Promise<void> {
    const tail = params['0'] ?? '';
    let key: string;
    try {
      key = decodeURIComponent(tail);
    } catch {
      throw new BadRequestException('Bad image path encoding.');
    }
    if (!key || key.includes('..') || !/^[A-Za-z0-9/._-]+$/.test(key)) {
      throw new BadRequestException('Bad image path.');
    }
    const img = await this.media.serveAvatar(key);
    if (!img) {
      res.status(404).json({ message: 'Image not found.' });
      return;
    }
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(img.body);
  }

  // ── Dispute evidence attachments (run #244) ───────────────────────────────

  /**
   * POST /media/disputes?disputeId=… — upload one evidence image (auth;
   * roster-member-of-the-dispute's-match or Admin; ≤3MB jpeg/png/webp by
   * magic bytes; 10/min). Returns the managed path the client then sends in
   * POST /matches/:id/dispute { evidencePaths }.
   */
  @Post('disputes')
  @UseGuards(JwtCookieAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DISPUTE_BYTES, files: 1 } }))
  uploadDisputeAttachment(
    @CurrentUser() user: { sub: string; role: string },
    @UploadedFile() file: Express.Multer['File'] | undefined,
    @Query('disputeId') disputeId: string,
  ) {
    if (!disputeId || !UUID_RE.test(disputeId)) {
      throw new BadRequestException('disputeId must be a valid dispute id.');
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    return this.media.uploadDisputeAttachment(user.sub, user.role, disputeId, {
      buffer: file.buffer,
      size: file.size,
      mimetype: file.mimetype,
    });
  }

  /**
   * P2-432 (run #248): the reporter's (or Admin's) view of what counts
   * against this dispute's stored-upload ceiling — removable (unattached) vs
   * immutable (attached evidence) — backing the sheet's storage-state UI on a
   * 409 cap error. MUST stay before the GET disputes/* wildcard.
   */
  @UseGuards(JwtCookieAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('disputes/:disputeId/uploads')
  listDisputeUploads(
    @CurrentUser() user: { sub: string; role: string },
    @Param('disputeId') disputeId: string,
  ) {
    if (!disputeId || !UUID_RE.test(disputeId)) {
      throw new BadRequestException('Bad dispute id.');
    }
    return this.media.listDisputeUploads(user.sub, user.role, disputeId);
  }

  /**
   * P2-432 (run #248): reporter/admin removal of ONE UNATTACHED stored upload
   * on a pre-terminal dispute — the self-service slot-freer the 409 cap copy
   * points at. Reporter-or-admin only (uniform 404 otherwise); attached
   * evidence 409s (immutable); terminal disputes 409 (the reaper owns those).
   */
  @UseGuards(JwtCookieAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Delete('disputes/:disputeId/uploads/:uploadId')
  deleteDisputeUpload(
    @CurrentUser() user: { sub: string; role: string },
    @Param('disputeId') disputeId: string,
    @Param('uploadId') uploadId: string,
  ) {
    if (!disputeId || !UUID_RE.test(disputeId)) {
      throw new BadRequestException('Bad dispute id.');
    }
    if (!uploadId || !/^[0-9a-f]{64}$/i.test(uploadId)) {
      throw new BadRequestException('Bad upload id.');
    }
    return this.media.deleteDisputeUpload(user.sub, user.role, disputeId, uploadId);
  }

  // ── Match-chat photos (P1-3 media leg, run #275) ──────────────────────────

  /**
   * POST /media/chat?matchId=… — upload one chat photo (auth; roster-member
   * of the match ONLY — no admin exemption, lobby rule; ≤3MB jpeg/png/webp
   * by magic bytes; 10/min). Returns the managed path the client then sends
   * in the message payload (`attachmentPath`) over WS or REST.
   */
  @Post('chat')
  @UseGuards(JwtCookieAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_CHAT_BYTES, files: 1 } }))
  uploadChatImage(
    @CurrentUser() user: { sub: string },
    @UploadedFile() file: Express.Multer['File'] | undefined,
    @Query('matchId') matchId: string,
  ) {
    if (!matchId || !UUID_RE.test(matchId)) {
      throw new BadRequestException('matchId must be a valid match id.');
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    return this.media.uploadChatImage(user.sub, matchId, {
      buffer: file.buffer,
      size: file.size,
      mimetype: file.mimetype,
    });
  }

  /**
   * POST /media/dm?conversationId=… — upload one DM photo (P2-482, run #294;
   * auth; conversation participant ONLY; ≤3MB jpeg/png/webp by magic bytes;
   * 10/min). Returns the managed path the client then sends in the message
   * payload (`attachmentPath`) over WS or REST.
   */
  @Post('dm')
  @UseGuards(JwtCookieAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DM_BYTES, files: 1 } }))
  uploadDmImage(
    @CurrentUser() user: { sub: string },
    @UploadedFile() file: Express.Multer['File'] | undefined,
    @Query('conversationId') conversationId: string,
  ) {
    if (!conversationId || !UUID_RE.test(conversationId)) {
      throw new BadRequestException('conversationId must be a valid conversation id.');
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException('No file uploaded (multipart field "file").');
    }
    return this.media.uploadDmImage(user.sub, conversationId, {
      buffer: file.buffer,
      size: file.size,
      mimetype: file.mimetype,
    });
  }

  /**
   * GET /media/dm/* — AUTH-GATED serve (DM photos are participants-only,
   * mirroring the conversation itself). 30/min/IP; prefix-pinned inside
   * StorageService (a /media/dm key can never read venues/avatars/disputes/
   * chat objects); participant-scoped inside MediaService (uniform 404 on
   * any denial); 404 unknown key; nosniff. Cache is `private` so shared
   * caches never keep a participants-only copy.
   */
  @UseGuards(JwtCookieAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('dm/*')
  async serveDmImage(
    @CurrentUser() user: { sub: string },
    @Param() params: Record<string, string>,
    @Res() res: Response,
  ): Promise<void> {
    const tail = params['0'] ?? '';
    let key: string;
    try {
      key = decodeURIComponent(tail);
    } catch {
      throw new BadRequestException('Bad image path encoding.');
    }
    if (!key || key.includes('..') || !/^[A-Za-z0-9/._-]+$/.test(key)) {
      throw new BadRequestException('Bad image path.');
    }
    const img = await this.media.serveDmImageForActor(user.sub, key);
    if (!img) {
      res.status(404).json({ message: 'Image not found.' });
      return;
    }
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(img.body);
  }

  /**
   * GET /media/chat/* — AUTH-GATED serve (lobby photos are members-only,
   * mirroring the chat itself). 30/min/IP; prefix-pinned inside
   * StorageService (a /media/chat key can never read venues/avatars/disputes
   * objects); member-scoped inside MediaService (uniform 404 on any denial);
   * 404 unknown key; nosniff. Cache is `private` so shared caches never keep
   * a members-only copy.
   */
  @UseGuards(JwtCookieAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('chat/*')
  async serveChatImage(
    @CurrentUser() user: { sub: string },
    @Param() params: Record<string, string>,
    @Res() res: Response,
  ): Promise<void> {
    const tail = params['0'] ?? '';
    let key: string;
    try {
      key = decodeURIComponent(tail);
    } catch {
      throw new BadRequestException('Bad image path encoding.');
    }
    if (!key || key.includes('..') || !/^[A-Za-z0-9/._-]+$/.test(key)) {
      throw new BadRequestException('Bad image path.');
    }
    const img = await this.media.serveChatImageForActor(user.sub, key);
    if (!img) {
      res.status(404).json({ message: 'Image not found.' });
      return;
    }
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(img.body);
  }

  /**
   * GET /media/disputes/* — AUTH-GATED serve (proof-of-payment screenshots are
   * not public). 30/min/IP; prefix-pinned inside StorageService (a
   * /media/disputes key can never read venues/avatars objects); 404 unknown
   * key; nosniff. Cache is `private` so shared caches never keep a copy.
   */
  @UseGuards(JwtCookieAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('disputes/*')
  async serveDisputeAttachment(
    @CurrentUser() user: { sub: string; role: string },
    @Param() params: Record<string, string>,
    @Res() res: Response,
  ): Promise<void> {
    const tail = params['0'] ?? '';
    let key: string;
    try {
      key = decodeURIComponent(tail);
    } catch {
      throw new BadRequestException('Bad image path encoding.');
    }
    if (!key || key.includes('..') || !/^[A-Za-z0-9/._-]+$/.test(key)) {
      throw new BadRequestException('Bad image path.');
    }
    const img = await this.media.serveDisputeAttachmentForActor(user.sub, user.role, key);
    if (!img) {
      res.status(404).json({ message: 'Image not found.' });
      return;
    }
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(img.body);
  }
}
