import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { AuditService } from './Audit.service';
import { MongoAuditSink } from './mongo-audit.sink';
import { BufferAuditSink } from './buffer-audit.sink';
import { BufferDrainer } from './buffer-drainer';
import { AuditReadService } from './audit-read.service';
import { AuditController } from './Audit.controller';
import { AuditPlatformController } from './Audit.platform.controller';

/** Global como `RedisModule`: auth, el throttler y el interceptor registran sin importarlo. */
@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (cfg: ConfigService) => ({
        secret: cfg.get<string>('config.jwtSecret'),
      }),
    }),
  ],
  controllers: [AuditController, AuditPlatformController],
  providers: [
    TenantGuard,
    AuditReadService,
    AuditService,
    MongoAuditSink,
    BufferAuditSink,
    BufferDrainer,
  ],
  exports: [AuditService, MongoAuditSink],
})
export class AuditModule {}
