import { Controller, Get, Header } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from 'src/permissions/permissions';
import { PlaceService } from './Place.service';

@ApiTags('places')
@Controller('places')
export class PlaceController {
  constructor(private readonly places: PlaceService) {}

  @Public()
  @Get()
  @Header('Cache-Control', 'public, max-age=86400')
  @ApiOperation({
    summary: 'Departamentos y municipios de Colombia, para elegir la ciudad',
  })
  all() {
    return this.places.all();
  }
}
