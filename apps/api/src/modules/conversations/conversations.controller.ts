import {
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiCookieAuth,
} from '@nestjs/swagger';
import { ConversationsService } from './conversations.service';
import { JwtCookieAuthGuard } from '../../common/guards/jwt-cookie-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ParseUuidShapePipe } from '../../common/validation/id-shape';
import { CreateConversationDto } from './dto/create-conversation.dto';
import { SendMessageDto } from './dto/send-message.dto';
import { ListConversationsQueryDto } from './dto/list-conversations-query.dto';
import { parseIntParam } from '../../common/utils/parse-int-param';

@ApiTags('conversations')
@ApiCookieAuth('access_token')
@UseGuards(JwtCookieAuthGuard)
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversationsService: ConversationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Find or create a 1:1 conversation with a user' })
  @ApiCreatedResponse({ description: 'The conversation.' })
  create(
    @CurrentUser() user: { sub: string },
    @Body() dto: CreateConversationDto,
  ) {
    return this.conversationsService.findOrCreateDirect(user.sub, dto.userId);
  }

  @Get()
  @ApiOperation({ summary: "List the authenticated user's conversations" })
  @ApiOkResponse({ description: 'Conversations with last message + unread.' })
  list(
    @CurrentUser() user: { sub: string },
    @Query() query: ListConversationsQueryDto,
  ) {
    return this.conversationsService.listForUser(
      user.sub,
      query.page ?? 1,
      query.perPage ?? 50,
    );
  }

  // P2-241: `:id` is UUID-shape validated at the pipe (clean 400, not a
  // doomed query that 500s on a garbage id).
  @Get(':id/messages')
  @ApiOperation({ summary: 'Get conversation message history' })
  @ApiOkResponse({ description: 'Messages (chronological).' })
  listMessages(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUuidShapePipe) id: string,
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ) {
    return this.conversationsService.listMessages(
      user.sub,
      id,
      parseIntParam(page, 1),
      parseIntParam(perPage, 30),
    );
  }

  @Post(':id/messages')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Send a message (REST fallback; WS is primary)' })
  @ApiCreatedResponse({ description: 'The created message with sender.' })
  sendMessage(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUuidShapePipe) id: string,
    @Body() dto: SendMessageDto,
  ) {
    return this.conversationsService.sendMessage(
      user.sub,
      id,
      dto.content ?? '',
      dto.clientMessageId,
      dto.attachmentPath,
    );
  }

  // P2-514 (run #295): sender-only soft delete. Uniform 404 (unknown id or
  // already-deleted), 403 for a participant who isn't the sender. The room
  // learns via the gateway-independent `dm-deleted` emit in the service path.
  @Delete(':id/messages/:messageId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete own message (tombstone; frees photo slots)' })
  @ApiOkResponse({ description: 'The tombstoned message row.' })
  deleteMessage(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUuidShapePipe) id: string,
    @Param('messageId', ParseUuidShapePipe) messageId: string,
  ) {
    return this.conversationsService.deleteMessage(user.sub, id, messageId);
  }

  // P2-520 (run #299): REST read-cursor fallback (WS `mark-read` is primary)
  // for reads that happen while the socket is down. Membership is asserted
  // first; an unknown-but-UUID-shaped id 403s (uniform with the WS check).
  @Patch(':id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark conversation read (REST fallback; WS is primary)' })
  @ApiOkResponse({ description: '{ ok: true } — read cursor advanced to now.' })
  async markRead(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUuidShapePipe) id: string,
  ): Promise<{ ok: true }> {
    await this.conversationsService.assertParticipant(user.sub, id);
    await this.conversationsService.markRead(user.sub, id);
    return { ok: true };
  }
}
