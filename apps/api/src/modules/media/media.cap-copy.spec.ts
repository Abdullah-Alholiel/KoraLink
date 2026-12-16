import { ConflictException } from '@nestjs/common';
import { MediaService } from './media.service';
import type { StorageService } from '../../common/storage/storage.service';

/**
 * P2-462 (run #265): the DISPUTE_UPLOAD_CAP 409 copy is ROLE-SCOPED.
 * Stored-upload management is reporter-or-Admin only (listDisputeUploads /
 * deleteDisputeUpload); a non-reporter roster member who fills the shared
 * cap must get copy that does NOT point them at a manager they cannot
 * open. (In-app the cap-409 viewer is always the reporter — the P2-435
 * refutation, run #265 — so this branch governs raw API clients and any
 * future surface. The stable `DISPUTE_UPLOAD_CAP` code is unchanged so
 * the PWA sheet contract holds; only the message differs.)
 *
 * Mock pattern: db-handle level (media.service.spec.ts precedent). The
 * FIRST select is the dispute lookup (findDispute), the SECOND is the
 * roster-membership probe (isRosterMember).
 */

type Rows = Record<string, unknown>[];

function makeDisputeDb(disputeRow: Rows, rosterRow: Rows = [{ id: 'mp1' }]) {
  const disputeChain = {
    from: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue(disputeRow),
      }),
    }),
  };
  const rosterChain = {
    from: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue(rosterRow),
      }),
    }),
  };
  let call = 0;
  return {
    select: jest.fn().mockImplementation(() => (call++ === 0 ? disputeChain : rosterChain)),
  };
}

const storage = {
  putDisputeAttachment: jest.fn(),
} as unknown as StorageService;

const FILE = { buffer: Buffer.from('fakejpeg'), size: 100, mimetype: 'image/jpeg' };
const CAP_ERR = new Error('dispute upload cap reached');

function makeService(db: ReturnType<typeof makeDisputeDb>) {
  const svc = Object.create(MediaService.prototype) as MediaService;
  (svc as unknown as { db: unknown }).db = db;
  (svc as unknown as { storage: StorageService }).storage = storage;
  (svc as unknown as { sentry: unknown }).sentry = undefined;
  return svc;
}

describe('DISPUTE_UPLOAD_CAP copy is role-scoped (P2-462)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (storage.putDisputeAttachment as jest.Mock).mockRejectedValue(CAP_ERR);
  });

  it('reporter gets the manager-pointing copy (they CAN open the manager)', async () => {
    const db = makeDisputeDb([{ id: 'd1', match_id: 'm1', reporter_id: 'user-1' }]);
    const err = await makeService(db)
      .uploadDisputeAttachment('user-1', 'Player', 'd1', FILE)
      .catch((e: unknown) => e as ConflictException);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toContain("Open the dispute's stored uploads");
    expect((err as ConflictException).message).not.toContain('The player who filed the dispute');
  });

  it('non-reporter roster member gets the role-scoped copy (NOT pointed at the manager)', async () => {
    const db = makeDisputeDb([{ id: 'd1', match_id: 'm1', reporter_id: 'user-1' }]);
    const err = await makeService(db)
      .uploadDisputeAttachment('user-2', 'Player', 'd1', FILE)
      .catch((e: unknown) => e as ConflictException);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toContain('The player who filed the dispute or an admin');
    expect((err as ConflictException).message).not.toContain("Open the dispute's stored uploads");
  });

  it('Admin keeps the manager-pointing copy (they CAN manage uploads)', async () => {
    const db = makeDisputeDb([{ id: 'd1', match_id: 'm1', reporter_id: 'user-1' }]);
    const err = await makeService(db)
      .uploadDisputeAttachment('admin-1', 'Admin', 'd1', FILE)
      .catch((e: unknown) => e as ConflictException);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).message).toContain("Open the dispute's stored uploads");
  });

  it('both variants keep the stable DISPUTE_UPLOAD_CAP code (PWA sheet contract)', async () => {
    const dbReporter = makeDisputeDb([{ id: 'd1', match_id: 'm1', reporter_id: 'user-1' }]);
    const reporterExc = await makeService(dbReporter)
      .uploadDisputeAttachment('user-1', 'Player', 'd1', FILE)
      .catch((e: unknown) => e as ConflictException);
    const dbOther = makeDisputeDb([{ id: 'd1', match_id: 'm1', reporter_id: 'user-1' }]);
    const otherExc = await makeService(dbOther)
      .uploadDisputeAttachment('user-2', 'Player', 'd1', FILE)
      .catch((e: unknown) => e as ConflictException);
    const getResponse = (exc: unknown) =>
      ((exc as ConflictException).getResponse() as { code?: string }).code;
    expect(getResponse(reporterExc)).toBe('DISPUTE_UPLOAD_CAP');
    expect(getResponse(otherExc)).toBe('DISPUTE_UPLOAD_CAP');
  });
});
