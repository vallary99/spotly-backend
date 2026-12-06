import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Highlight, HighlightLike, HighlightReport, HighlightView } from './entities/highlight.entity';
import { MediaModule } from '../media/media.module';
import { Business } from '../business/entities/business.entity';
import { HighlightsService } from './highlights.service';
import { AdminHighlightsController, HighlightsController } from './highlights.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Highlight, HighlightLike, HighlightReport, HighlightView, Business]), MediaModule],
  providers: [HighlightsService],
  controllers: [HighlightsController, AdminHighlightsController],
})
export class HighlightsModule {}
