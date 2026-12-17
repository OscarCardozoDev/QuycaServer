import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from 'src/prisma/prisma.module';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { NotificationRecipients } from './notification-recipients';
import { NotificationBus } from './notification-bus';
import { NotificationMailer } from './notification-mailer';
import { NotificationCounters } from './notification-counters';

/**
 * Los módulos que notifican no importan éste: emiten un evento de dominio
 * (`src/events/domain-events.ts`) y `NotificationsService` lo escucha.
 */
@Module({
  imports: [
    PrismaModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('config.jwtSecret'),
      }),
    }),
  ],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationRecipients,
    NotificationBus,
    NotificationMailer,
    NotificationCounters,
  ],
})
export class NotificationsModule {}
