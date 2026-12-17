import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from 'src/prisma/prisma.module';
import { PhotosModule } from 'src/modules/photos/Photos.module';
import { EventModule } from 'src/modules/events/Event.module';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { VenueController } from './Venue.controller';
import { MeVenueBookingsController } from './MeVenueBookings.controller';
import { VenueService } from './Venue.service';
import { VenueBookingService } from './Venue-booking.service';
import { VenueBookingExpirer } from './venue-booking-expirer';

@Module({
  imports: [
    PrismaModule,
    PhotosModule,
    EventModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (cfg: ConfigService) => ({
        secret: cfg.get<string>('config.jwtSecret'),
        signOptions: { expiresIn: '1d' },
      }),
    }),
  ],
  controllers: [VenueController, MeVenueBookingsController],
  providers: [VenueService, VenueBookingService, VenueBookingExpirer, TenantGuard, ContextRoleGuard],
  exports: [VenueService, VenueBookingService],
})
export class VenueModule {}
