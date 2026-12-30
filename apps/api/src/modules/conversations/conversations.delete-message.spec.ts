import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { conversations, conversation_participants, users } from '../../database/schema';
import { ConversationsService } from './conversations.service';

/**
 * P2-514 (run #295): sender-only soft delete contract.
 *
 * Stub shape mirrors the sendMessage tx stub (conversations.service.spec.ts):
 * the tx callback sees the SAME chain surface as the outer db. The guarded
 * UPDATE is the claim — `update().set().where().returning()` resolves to the
 * claimed rows (0 rows on any mismatch: unknown id / wrong sender / already
 * deleted). The follow-up diagnostics SELECT runs through `select()`.
 */
describe('ConversationsService.deleteMessage — sender-only tombstone (P2-514, run #295)', () => {
  const NOW = new Date('2026-12-25T15:30:00Z');

  function makeService(opts: {
    conversationExists?: boolean;
    existingRow?: Record<string, unknown> | undefined;
    claimUpdates?: boolean;
    storageError?: boolean;
  }) {
    const {
      conversationExists = true,
      existingRow,
      claimUpdates = true,
      storageError = false,
    } = opts;

    // The claim UPDATE: returns 1 row when the guarded claim wins (the
    // normal case), 0 rows when a concurrent delete emptied it. NOTE: the
    // service NEVER reads attachment_path from the claim — UPDATE…RETURNING
    // yields the POST-update row where it is already NULL (PR-Agent r1 on
    // PR #422); the stub's returning payload intentionally carries no path.
    const updateReturn = jest.fn(async () =>
      claimUpdates
        ? [{
            id: 'm1',
            conversation_id: 'c1',
            created_at: new Date('2026-12-25T15:00:00Z'),
            client_message_id: 'cid-1',
            deleted_at: NOW,
            deleted_by: 'u1',
          }]
        : [],
    );
    const updateSet = jest.fn(() => ({
      where: () => ({ returning: updateReturn }),
    }));
    const updateFn = jest.fn(() => ({ set: updateSet }));

    // Dispatch on the FROM table identity (imported schema objects) — the
    // conversation lookup, participant proof, pre-read and sender-view use
    // different tables; the table is the reliable discriminator.
    const convLookup = jest.fn(() => ({
      where: () => ({
        limit: () => ({
          for: () =>
            Promise.resolve(conversationExists ? [{ id: 'c1' }] : []),
        }),
      }),
    }));
    const participantLookup = jest.fn(() => ({
      where: () => ({
        limit: () => Promise.resolve([{ id: 'cp1' }]),
      }),
    }));
    const preReadLookup = jest.fn(() => ({
      where: () => ({
        limit: () => Promise.resolve(existingRow ? [existingRow] : []),
      }),
    }));
    const usersLookup = jest.fn(() => ({
      where: () => ({
        limit: () => Promise.resolve([{ id: 'sender-view', full_name: null, handle: null, avatar_url: null }]),
      }),
    }));
    const selectFrom = jest.fn((_projection?: Record<string, unknown>) => ({
      from: (table: unknown) =>
        table === conversations
          ? convLookup()
          : table === conversation_participants
            ? participantLookup()
            : table === users
              ? usersLookup()
              : preReadLookup(),
    }));

    const chain: any = {
      select: selectFrom,
      update: updateFn,
    };

    const deleteDmImage = jest.fn(async () => {
      if (storageError) throw new Error('storage down');
    });

    const db: any = {
      transaction: async (cb: (tx: unknown) => Promise<unknown>) => cb(chain),
      select: selectFrom,
      update: updateFn,
    };

    const realtime = { emitToConversationRoom: jest.fn(), isUserOnline: jest.fn(() => true) };

    const service = new ConversationsService(
      db,
      { record: jest.fn(async () => undefined) } as never,
      { sendPushToUsers: jest.fn(async () => 0) } as never,
      realtime as never,
      { assertNotBlockedBetweenMany: jest.fn(async () => undefined) } as never,
      { deleteDmImage } as never,
    );
    return { service, updateFn, updateSet, updateReturn, selectFrom, deleteDmImage, realtime, convLookup };
  }

  it('happy path: pre-read captures the photo path, claims the row, blanks content/photo, returns the tombstone', async () => {
    const { service, updateSet, deleteDmImage, realtime, updateFn } = makeService({
      existingRow: {
        id: 'm1',
        sender_id: 'u1',
        deleted_at: null,
        attachment_path: '/media/dm/c1/abc.png',
      },
    });

    const res = await service.deleteMessage('u1', 'c1', 'm1');

    // The UPDATE carried the tombstone payload.
    expect(updateFn).toHaveBeenCalledTimes(1);
    expect(updateSet).toHaveBeenCalledWith({
      deleted_at: expect.any(Date),
      deleted_by: 'u1',
      content: '',
      attachment_path: null,
    });
    // Response shape: fully populated PersonalMessage with blanked content.
    expect(res).toMatchObject({
      id: 'm1',
      conversation_id: 'c1',
      content: '',
      attachment_path: null,
      sender: { id: 'sender-view' },
    });
    // Photo object freed best-effort — the path came from the PRE-READ
    // (UPDATE…RETURNING yields the post-update NULL; PR-Agent r1 PR #422).
    expect(deleteDmImage).toHaveBeenCalledWith('/media/dm/c1/abc.png');
    // Room broadcast carried ids only.
    expect(realtime.emitToConversationRoom).toHaveBeenCalledWith('c1', 'dm-deleted', {
      conversationId: 'c1',
      messageId: 'm1',
      deletedAt: NOW,
      clientMessageId: 'cid-1',
    });
  });

  it('text-only delete: no storage call, broadcast still fires', async () => {
    const { service, deleteDmImage, realtime } = makeService({
      existingRow: {
        id: 'm2', sender_id: 'u1', deleted_at: null, attachment_path: null,
      },
    });
    await service.deleteMessage('u1', 'c1', 'm2');
    expect(deleteDmImage).not.toHaveBeenCalled();
    expect(realtime.emitToConversationRoom).toHaveBeenCalledTimes(1);
  });

  it('unknown conversation → 404 before any UPDATE', async () => {
    const { service, updateFn } = makeService({ conversationExists: false });
    await expect(service.deleteMessage('u1', 'c1', 'm1')).rejects.toThrow(NotFoundException);
    expect(updateFn).not.toHaveBeenCalled();
  });

  it('row exists + other sender → 403 before any UPDATE (never leaks the tombstone distinction)', async () => {
    const { service, updateFn } = makeService({
      existingRow: { id: 'm1', sender_id: 'someone-else', deleted_at: null, attachment_path: null },
    });
    await expect(service.deleteMessage('u1', 'c1', 'm1')).rejects.toThrow(ForbiddenException);
    expect(updateFn).not.toHaveBeenCalled();
  });

  it('pre-read sees deleted_at → 404 before any UPDATE (double-delete is a no-leak 404)', async () => {
    const { service, updateFn } = makeService({
      existingRow: { id: 'm1', sender_id: 'u1', deleted_at: NOW, attachment_path: null },
    });
    await expect(service.deleteMessage('u1', 'c1', 'm1')).rejects.toThrow(NotFoundException);
    expect(updateFn).not.toHaveBeenCalled();
  });

  it('row gone → 404', async () => {
    const { service } = makeService({ existingRow: undefined });
    await expect(service.deleteMessage('u1', 'c1', 'm-nope')).rejects.toThrow(NotFoundException);
  });

  it('concurrent delete emptied the claim → truthful 404 (no double tombstone)', async () => {
    const { service } = makeService({
      existingRow: { id: 'm1', sender_id: 'u1', deleted_at: null, attachment_path: null },
      claimUpdates: false,
    });
    await expect(service.deleteMessage('u1', 'c1', 'm1')).rejects.toThrow(NotFoundException);
  });

  it('photo delete: storage failure never fails the request (tombstone is the source of truth)', async () => {
    const { service, deleteDmImage } = makeService({
      existingRow: {
        id: 'm3', sender_id: 'u1', deleted_at: null,
        attachment_path: '/media/dm/c1/x.png',
      },
      storageError: true,
    });
    const res = await service.deleteMessage('u1', 'c1', 'm3');
    expect(deleteDmImage).toHaveBeenCalledTimes(1);
    expect(res.attachment_path).toBeNull();
  });
});
