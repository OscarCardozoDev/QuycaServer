import { Global, Module } from '@nestjs/common';
import { AuditService } from './Audit.service';
import { MongoAuditSink } from './mongo-audit.sink';
import { BufferAuditSink } from './buffer-audit.sink';
import { BufferDrainer } from './buffer-drainer';

/** Global como `RedisModule`: auth, el throttler y el interceptor registran sin importarlo. */
@Global()
@Module({
  providers: [AuditService, MongoAuditSink, BufferAuditSink, BufferDrainer],
  exports: [AuditService, MongoAuditSink],
})
export class AuditModule {}
