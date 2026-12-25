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
    claimed?: Array<Record<string, unknown>>;
    existingRow?: Record<string, unknown> | undefined;
    storageError?: boolean;
  }) {
    const { conversationExists = true, claimed = [], existingRow, storageError = false } = opts;

    const updateReturn = jest.fn(async () => claimed);
    const updateSet = jest.fn(() => ({
      where: () => ({ returning: updateReturn }),
    }));
    const updateFn = jest.fn(() => ({ set: updateSet }));

    // Dispatch on the FROM table identity (imported schema objects) — the
    // conversation lookup, participant proof and diagnostics SELECT all use
    // single-ish projections; the table is the reliable discriminator.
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
    const diagnosticsLookup = jest.fn(() => ({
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
              : diagnosticsLookup(),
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

  it('happy path: claims the row (sender+live guard), blanks content/photo, returns the tombstone with sender view', async () => {
    const claimed = [{
      id: 'm1',
      conversation_id: 'c1',
      attachment_path: '/media/dm/c1/abc.png',
      created_at: new Date('2026-12-25T15:00:00Z'),
      client_message_id: 'cid-1',
      deleted_at: NOW,
      deleted_by: 'u1',
    }];
    const { service, updateSet, deleteDmImage, realtime, updateFn } = makeService({ claimed });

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
      deleted_at: NOW,
      deleted_by: 'u1',
      sender: { id: 'sender-view' },
    });
    // Photo object freed best-effort.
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
      claimed: [{
        id: 'm2', conversation_id: 'c1', attachment_path: null,
        created_at: new Date(), client_message_id: null,
        deleted_at: NOW, deleted_by: 'u1',
      }],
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

  it('claim miss + row exists + other sender → 403 (never leaks the tombstone distinction)', async () => {
    const { service } = makeService({
      claimed: [],
      existingRow: { id: 'm1', sender_id: 'someone-else', deleted_at: null },
    });
    await expect(service.deleteMessage('u1', 'c1', 'm1')).rejects.toThrow(ForbiddenException);
  });

  it('claim miss + row exists + already deleted → 404 (double-delete is a no-leak 404)', async () => {
    const { service } = makeService({
      claimed: [],
      existingRow: { id: 'm1', sender_id: 'u1', deleted_at: NOW },
    });
    await expect(service.deleteMessage('u1', 'c1', 'm1')).rejects.toThrow(NotFoundException);
  });

  it('claim miss + row gone → 404', async () => {
    const { service } = makeService({ claimed: [], existingRow: undefined });
    await expect(service.deleteMessage('u1', 'c1', 'm-nope')).rejects.toThrow(NotFoundException);
  });

  it('photo delete: storage failure never fails the request (tombstone is the source of truth)', async () => {
    const { service, deleteDmImage } = makeService({
      claimed: [{
        id: 'm3', conversation_id: 'c1', attachment_path: '/media/dm/c1/x.png',
        created_at: new Date(), client_message_id: null,
        deleted_at: NOW, deleted_by: 'u1',
      }],
      storageError: true,
    });
    const res = await service.deleteMessage('u1', 'c1', 'm3');
    expect(deleteDmImage).toHaveBeenCalledTimes(1);
    expect(res.attachment_path).toBeNull();
  });
});
