import { Body, Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from 'src/guards/jwt.guard';
import { CurrentUser } from 'src/decorators/currentUser';
import { AnySession } from 'src/permissions/permissions';
import { VenueBookingService } from './Venue-booking.service';
import { CancelMyVenueBookingDto, MyVenueBookingsDto, VenueIdParamDto } from './Venue.dto';

/** Las solicitudes de la persona con sesión, en cualquier institución. */
@ApiTags('venues')
@Controller('me/venue-bookings')
export class MeVenueBookingsController {
  constructor(private readonly bookings: VenueBookingService) {}

  @AnySession()
  @UseGuards(AuthGuard)
  @Get()
  @ApiOperation({ summary: 'Mis solicitudes de espacio' })
  mine(@Query() query: MyVenueBookingsDto, @CurrentUser('uid') uid: string) {
    return this.bookings.mine(uid, query);
  }

  @AnySession()
  @UseGuards(AuthGuard)
  @Patch(':id/cancel')
  @ApiOperation({ summary: 'Cancelar una solicitud propia' })
  cancel(
    @Param() { id }: VenueIdParamDto,
    @Body() { reason }: CancelMyVenueBookingDto,
    @CurrentUser('uid') uid: string,
  ) {
    return this.bookings.cancelMine(uid, id, reason);
  }
}
