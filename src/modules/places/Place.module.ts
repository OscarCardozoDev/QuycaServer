import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { PlaceController } from './Place.controller';
import { PlaceService } from './Place.service';

@Module({
  imports: [PrismaModule],
  controllers: [PlaceController],
  providers: [PlaceService],
})
export class PlaceModule {}
