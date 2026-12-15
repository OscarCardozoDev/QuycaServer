import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventController } from './Event.controller';
import { EventService } from './Event.service';
import { PrismaModule } from 'src/prisma/prisma.module';
import { PhotosModule } from 'src/modules/photos/Photos.module';
import { JwtModule } from '@nestjs/jwt';

@Module({
  imports: [
    PrismaModule,
    PhotosModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('config.jwtSecret'),
        signOptions: { expiresIn: '365d' },
      }),
    }),
  ],
  controllers: [EventController],
  providers: [EventService],
  exports: [EventService],
})
export class EventModule {}
