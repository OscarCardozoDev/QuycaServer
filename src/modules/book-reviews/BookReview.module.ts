import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from 'src/prisma/prisma.module';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { BookController } from './Book.controller';
import { BookService } from './Book.service';
import { BookReviewController } from './BookReview.controller';
import { BookReviewService } from './BookReview.service';

// La Fase 4 agrega BookReviewController/Service acá mismo — no un módulo
// nuevo, este ya se llama BookReviewModule pensando en eso.
@Module({
  imports: [
    PrismaModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('config.jwtSecret'),
        signOptions: { expiresIn: '1d' },
      }),
    }),
  ],
  controllers: [BookController, BookReviewController],
  providers: [BookService, BookReviewService, TenantGuard, ContextRoleGuard],
  exports: [BookService, BookReviewService],
})
export class BookReviewModule {}
