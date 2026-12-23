import {
  ApiProperty,
  ApiPropertyOptional,
  type ApiPropertyOptions,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsUUID, ValidateIf } from 'class-validator';
import { PRACTICE_SLUGS } from './Lesson.constants';
import { IsStudyConfig, type StudyConfig } from './Study.config';

export class StudyLessonParamsDto {
  @ApiProperty({ example: 'uuid-de-la-leccion' })
  @IsUUID()
  lessonId: string;
}

export class StudyItemParamsDto extends StudyLessonParamsDto {
  @ApiProperty({ example: 'uuid-del-item' })
  @IsUUID()
  itemId: string;
}

const CONFIG_DOC: ApiPropertyOptions = {
  type: 'object',
  additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }] },
  example: { bpm: 80, meter: '3/4' },
};

// Se entrega el objeto tal como llegó: class-transformer descarta en silencio
// llaves como `toString`.
const Raw = () =>
  Transform(({ obj }: { obj: { config?: unknown } }) => obj.config);

export class StudyItemDto {
  @ApiProperty({ enum: PRACTICE_SLUGS, example: 'metronomo' })
  @IsIn(PRACTICE_SLUGS)
  slug: string;

  @ApiPropertyOptional(CONFIG_DOC as object)
  @Raw()
  @ValidateIf((o: StudyItemDto) => o.config !== undefined)
  @IsStudyConfig()
  config?: StudyConfig;
}

export class StudyConfigDto {
  @ApiProperty(CONFIG_DOC)
  @Raw()
  @IsStudyConfig()
  config: StudyConfig;
}
