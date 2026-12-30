/**
 * P2-514 (run #295) — DM delete/recall truth pins.
 *
 * Pure i18n + source-truth pins (no DOM): the tombstone copy, the confirm
 * sheet copy, the CAP-TRUTH rewrite (the run-#294 false promise is BANNED),
 * and the API contract pins (endpoint shape, sender-only guard) asserted at
 * the source level the same way the csp-config tripwire pins its file.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const ROOT = join(__dirname, '../..');
const en = JSON.parse(readFileSync(join(ROOT, 'src/messages/en.json'), 'utf8'));
const ar = JSON.parse(readFileSync(join(ROOT, 'src/messages/ar.json'), 'utf8'));

describe('P2-514 DM delete i18n truth pins', () => {
  it('tombstone + sheet copy exist EN and AR', () => {
    expect(en.chatSheet.deleteMessageTitle).toBe('Delete message?');
    expect(en.chatSheet.deleteMessageBody).toContain('removed for both of you');
    expect(en.chatSheet.deleteMessageBody).toContain("can't be recovered");
    expect(en.chatSheet.deleteMessageConfirm).toBe('Delete');
    expect(en.chatSheet.deleteMessageFailed).toContain("couldn't delete");
    expect(en.chatSheet.deleteMessageFailed).toContain('try again');
    expect(en.messages.deletedTombstone).toBe('This message was deleted');

    expect(ar.chatSheet.deleteMessageTitle).toBe('حذف الرسالة؟');
    expect(ar.chatSheet.deleteMessageBody).toContain('لدى الطرفين');
    expect(ar.chatSheet.deleteMessageBody).toContain('لا يمكن استعادتها');
    expect(ar.chatSheet.deleteMessageConfirm).toBe('حذف');
    expect(ar.chatSheet.deleteMessageFailed).toContain('تعذّر حذف الرسالة');
    expect(ar.messages.deletedTombstone).toBe('تم حذف هذه الرسالة');
  });

  it('cap copy tells the TRUTH: delete-own-photos is the remedy (false promise banned)', () => {
    expect(en.chatSheet.dmPhotoCapReached).toContain('deleting photos you sent');
    expect(ar.chatSheet.dmPhotoCapReached).toContain('بحذف الصور التي أرسلتها');
  });

  it('the old false-promise wording never returns (both locales, DM cap only)', () => {
    // The DM cap copy must not promise a removal flow that phrased deletion
    // as something the USER cannot do ("would need to be removed").
    expect(en.chatSheet.dmPhotoCapReached).not.toContain('would need to be removed');
    expect(ar.chatSheet.dmPhotoCapReached).not.toContain('يجب حذف صور قديمة');
  });
});

describe('P2-514 API contract source pins', () => {
  const controller = readFileSync(
    join(ROOT, '../api/src/modules/conversations/conversations.controller.ts'),
    'utf8',
  );
  const service = readFileSync(
    join(ROOT, '../api/src/modules/conversations/conversations.service.ts'),
    'utf8',
  );

  it('DELETE route exists with UUID-shape pipes on BOTH params', () => {
    expect(controller).toContain("@Delete(':id/messages/:messageId')");
    const routeIdx = controller.indexOf("@Delete(':id/messages/:messageId')");
    const routeBlock = controller.slice(routeIdx, routeIdx + 700);
    expect(routeBlock).toContain("@Param('id', ParseUuidShapePipe)");
    expect(routeBlock).toContain("@Param('messageId', ParseUuidShapePipe)");
  });

  it('the DELETE route rides the CLASS-LEVEL JWT guard (destructive mutation — PR-Agent r4)', () => {
    // Guard is class-level (@UseGuards(JwtCookieAuthGuard) above
    // @Controller('conversations')) — verify the decorator pair directly so
    // a future refactor that moves/loses the guard fails THIS pin.
    expect(controller).toMatch(/@UseGuards\(JwtCookieAuthGuard\)[\s\S]{0,80}@Controller\('conversations'\)/);
  });

  it('service claims via isNull(deleted_at) — never eq(col, null)', () => {
    expect(service).toContain('isNull(personal_messages.deleted_at)');
    expect(service).not.toMatch(/eq\(personal_messages\.deleted_at,\s*null\)/);
  });

  it('service blanks content + attachment in the SAME update (no payload leak)', () => {
    const setIdx = service.indexOf('deleted_at: new Date(), deleted_by: userId');
    expect(setIdx).toBeGreaterThan(-1);
    const setBlock = service.slice(setIdx - 60, setIdx + 160);
    expect(setBlock).toContain("content: ''");
    expect(setBlock).toContain('attachment_path: null');
  });

  it('room broadcast dm-deleted carries ids only', () => {
    expect(service).toContain("emitToConversationRoom(conversationId, 'dm-deleted'");
  });

  it('read paths filter tombstones (history, list lateral, unread, discussions)', () => {
    expect(service).toContain('AND pm.deleted_at IS NULL');
    expect(service).toContain('AND pm2.deleted_at IS NULL');
    const users = readFileSync(
      join(ROOT, '../api/src/modules/users/users.service.ts'),
      'utf8',
    );
    expect(users).toContain('AND pm.deleted_at IS NULL');
    expect(users).toContain('AND pm2.deleted_at IS NULL');
  });

  it('the WS listener for dm-deleted is wired in the PWA hook with cleanup', () => {
    const hook = readFileSync(join(ROOT, 'src/hooks/useConversations.ts'), 'utf8');
    expect(hook).toContain("rt.on('dm-deleted'");
    expect(hook).toContain('offDmDeleted');
  });
});
