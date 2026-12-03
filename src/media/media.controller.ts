import { BadRequestException, Body, Controller, Delete, Param, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MediaService } from './media.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { MediaType } from './entities/media.entity';

@Controller('businesses/:id/media')
export class MediaController {
  constructor(private service: MediaService) {}

  @Post('upload-url')
  getUploadUrl(
    @CurrentUser() user: any,
    @Param('id') businessId: string,
    @Query('type') type: MediaType,
    @Query('ext') ext: string,
  ) {
    return this.service.getUploadUrl(businessId, user.userId, type, ext);
  }

  // multipart upload straight into the quality gate: the client POSTs the
  // bytes here with the key returned by /upload-url, and the backend runs
  // the quality check before persisting anything to storage.
  @Post()
  @UseInterceptors(FileInterceptor('file'))
  async submit(
    @CurrentUser() user: any,
    @Param('id') businessId: string,
    @UploadedFile() file: any,
    @Query('type') type: MediaType,
    @Query('url') url: string,
    @Query('storageKey') storageKey: string,
    @Query('durationSeconds') durationSeconds?: string,
  ) {
    return this.service.submitForQualityCheck({
      businessId,
      ownerId: user.userId,
      type,
      url,
      storageKey,
      buffer: file.buffer,
      durationSeconds: durationSeconds ? Number(durationSeconds) : undefined,
    });
  }

  @Post('confirm-video')
  confirmVideoUpload(
    @CurrentUser() user: any,
    @Param('id') businessId: string,
    @Body('url') url: string,
    @Body('storageKey') storageKey: string,
    @Body('durationSeconds') durationSeconds: number,
  ) {
    return this.service.confirmVideoUpload({
      businessId,
      ownerId: user.userId,
      url,
      storageKey,
      durationSeconds,
    });
  }

  @Delete(':mediaId')
  remove(@CurrentUser() user: any, @Param('id') businessId: string, @Param('mediaId') mediaId: string) {
    return this.service.remove(businessId, mediaId, user.userId);
  }

  // Val, Sep 2026: "allow user to move the images they upload... not
  // just having a default crop line." x/y are percentages (0-100).
  @Put(':mediaId/focal-point')
  setFocalPoint(
    @CurrentUser() user: any,
    @Param('id') businessId: string,
    @Param('mediaId') mediaId: string,
    @Body('x') x: number,
    @Body('y') y: number,
  ) {
    return this.service.setFocalPoint(businessId, mediaId, user.userId, x, y);
  }
}


// Business profile photo (Val, Dec 2026): the round avatar on Highlights.
@Controller('businesses/:id/profile-photo')
export class ProfilePhotoController {
  constructor(private service: MediaService) {}

  @Post()
  @UseInterceptors(FileInterceptor('file'))
  upload(@CurrentUser() user: any, @Param('id') businessId: string, @UploadedFile() file: any) {
    if (!file?.buffer) throw new BadRequestException('Please choose a photo.');
    return this.service.setProfilePhoto(businessId, user.userId, file.buffer);
  }

  @Delete()
  remove(@CurrentUser() user: any, @Param('id') businessId: string) {
    return this.service.removeProfilePhoto(businessId, user.userId);
  }
}
