import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Experience } from '../experience/entities/experience.entity';
import { Business } from '../business/entities/business.entity';
import { Media } from '../media/entities/media.entity';
import { EmailSendLog } from '../email/entities/email-send-log.entity';
import { EmailModule } from '../email/email.module';
import { SystemConfigModule } from '../config/config.module';
import { RecapService } from './recap.service';
import { RecapController } from './recap.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Experience, Business, Media, EmailSendLog]), EmailModule, SystemConfigModule],
  providers: [RecapService],
  controllers: [RecapController],
  exports: [RecapService],
})
export class RecapModule {}
