import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from 'src/prisma/prisma.module';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ProductModule } from 'src/modules/products/Product.module';
import { EventModule } from 'src/modules/events/Event.module';
import { VenueModule } from 'src/modules/venues/Venue.module';
import { LessonModule } from 'src/modules/lessons/Lesson.module';
import { PendingController } from './Pending.controller';
import { PendingService } from './Pending.service';

@Module({
  imports: [
    PrismaModule,
    ProductModule,
    EventModule,
    VenueModule,
    LessonModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (cfg: ConfigService) => ({
        secret: cfg.get<string>('config.jwtSecret'),
      }),
    }),
  ],
  controllers: [PendingController],
  providers: [PendingService, TenantGuard],
})
export class PendingModule {}
