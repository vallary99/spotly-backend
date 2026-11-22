import { Controller, Get, Param, Post } from '@nestjs/common';
import { RecapService } from './recap.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole } from '../auth/entities/user.entity';

@Controller()
export class RecapController {
  constructor(private service: RecapService) {}

  @Roles(UserRole.BUSINESS_OWNER, UserRole.ADMIN)
  @Get('businesses/:id/recap-status')
  status(@CurrentUser() user: any, @Param('id') businessId: string) {
    return this.service.status(businessId, user.userId);
  }

  @Roles(UserRole.BUSINESS_OWNER, UserRole.ADMIN)
  @Post('experiences/:id/recap-dismiss')
  dismiss(@CurrentUser() user: any, @Param('id') id: string) {
    return this.service.dismiss(id, user.userId);
  }
}
