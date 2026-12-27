import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConversationsController } from './conversations.controller';
import { ConversationsService } from './conversations.service';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { ParseUuidShapePipe } from '../../common/validation/id-shape';

/**
 * P2-520 (run #299): PATCH /conversations/:id/read — REST read-cursor
 * fallback for reads that happen while the DM socket is down.
 *
 * Real controller + real service; the DB-touching methods are stubbed with
 * jest spies so the real `assertParticipant` (→ isParticipant) logic decides
 * the 403 path.
 */
describe('ConversationsController.markRead — PATCH :id/read (P2-520, run #299)', () => {
  const CONV_ID = '11111111-2222-4333-8444-555555555555';
  const USER = { sub: 'user-me' };

  function makeController(opts: { participant: boolean }) {
    const service = new ConversationsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const isParticipant = jest
      .spyOn(service, 'isParticipant')
      .mockResolvedValue(opts.participant);
    const markRead = jest.spyOn(service, 'markRead').mockResolvedValue(undefined);
    const controller = new ConversationsController(service);
    return { controller, isParticipant, markRead };
  }

  it('returns { ok: true } and advances the cursor for a participant', async () => {
    const { controller, isParticipant, markRead } = makeController({ participant: true });
    await expect(controller.markRead(USER, CONV_ID)).resolves.toEqual({ ok: true });
    expect(isParticipant).toHaveBeenCalledWith('user-me', CONV_ID);
    expect(markRead).toHaveBeenCalledTimes(1);
    expect(markRead).toHaveBeenCalledWith('user-me', CONV_ID);
  });

  it('403s a non-participant (incl. unknown-but-UUID-shaped ids) and never calls markRead', async () => {
    const { controller, markRead } = makeController({ participant: false });
    await expect(controller.markRead(USER, CONV_ID)).rejects.toBeInstanceOf(ForbiddenException);
    expect(markRead).not.toHaveBeenCalled();
  });

  it('the :id UUID-shape pipe rejects garbage ids with 400', () => {
    const pipe = new ParseUuidShapePipe();
    expect(() => pipe.transform('not-a-uuid')).toThrow(BadRequestException);
    expect(() => pipe.transform("1' OR '1'='1")).toThrow(BadRequestException);
    expect(pipe.transform(CONV_ID)).toBe(CONV_ID);

    // …and it is actually bound to the route's `id` param.
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      ConversationsController,
      'markRead',
    ) as Record<string, { data?: unknown; pipes?: unknown[] }>;
    const idArg = Object.values(args).find((a) => a.data === 'id');
    expect(idArg?.pipes).toContain(ParseUuidShapePipe);
  });
});
