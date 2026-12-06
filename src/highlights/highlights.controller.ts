import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { HighlightsService } from './highlights.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole } from '../auth/entities/user.entity';
import { HighlightStatus } from './entities/highlight.entity';

@Controller()
export class HighlightsController {
  constructor(private service: HighlightsService) {}

  @Public()
  @Get('highlights')
  feed(
    @CurrentUser() user: any,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
    @Query('businessId') businessId?: string,
    @Query('exclude') exclude?: string,
  ) {
    return this.service.feed(user?.userId, limit ? Number(limit) : undefined, cursor, businessId, exclude);
  }

  @Post('highlight-views')
  markViewed(@CurrentUser() user: any, @Body() body: { ids: string[] }) {
    return this.service.markViewed(user.userId, body?.ids);
  }

  @Delete('highlight-views')
  clearViews(@CurrentUser() user: any) {
    return this.service.clearViews(user.userId);
  }

  @Public()
  @Get('highlights/:id')
  getOne(@CurrentUser() user: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.getOne(id, user?.userId);
  }

  @Post('highlights/:id/like')
  like(@CurrentUser() user: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.like(id, user.userId);
  }

  @Delete('highlights/:id/like')
  unlike(@CurrentUser() user: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.unlike(id, user.userId);
  }

  @Post('highlights/:id/report')
  report(@CurrentUser() user: any, @Param('id', ParseUUIDPipe) id: string, @Body('reason') reason?: string) {
    return this.service.report(id, user.userId, reason);
  }

  @Roles(UserRole.BUSINESS_OWNER, UserRole.ADMIN)
  @Post('businesses/:id/highlights/upload-url')
  uploadUrl(@CurrentUser() user: any, @Param('id') businessId: string, @Query('ext') ext: string) {
    return this.service.uploadUrl(businessId, user.userId, ext);
  }

  @Roles(UserRole.BUSINESS_OWNER, UserRole.ADMIN)
  @Post('businesses/:id/highlights')
  create(
    @CurrentUser() user: any,
    @Param('id') businessId: string,
    @Body() body: { url: string; storageKey: string; durationSeconds: number; caption?: string },
  ) {
    return this.service.create(businessId, user.userId, body);
  }

  @Roles(UserRole.BUSINESS_OWNER, UserRole.ADMIN)
  @Get('businesses/:id/highlights/can-post')
  canPost(@CurrentUser() user: any, @Param('id') businessId: string) {
    return this.service.canPost(businessId, user.userId);
  }

  @Roles(UserRole.BUSINESS_OWNER, UserRole.ADMIN)
  @Get('businesses/:id/highlights')
  mine(@CurrentUser() user: any, @Param('id') businessId: string) {
    return this.service.listForBusiness(businessId, user.userId);
  }

  @Roles(UserRole.BUSINESS_OWNER, UserRole.ADMIN)
  @Delete('highlights/:id')
  removeOwn(@CurrentUser() user: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.removeOwn(id, user.userId);
  }
}

@Controller('admin/highlights')
@Roles(UserRole.ADMIN)
export class AdminHighlightsController {
  constructor(private service: HighlightsService) {}

  @Get()
  list(@Query('status') status?: HighlightStatus) {
    return this.service.adminList(status && Object.values(HighlightStatus).includes(status) ? status : undefined);
  }

  @Get('counts')
  counts() {
    return this.service.adminCounts();
  }

  @Put(':id/approve')
  approve(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.approve(id);
  }

  @Put(':id/reject')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body('reason') reason?: string) {
    return this.service.reject(id, reason);
  }

  @Put(':id/remove')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.adminRemove(id);
  }
}
