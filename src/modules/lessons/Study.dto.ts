import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString } from 'class-validator';
import { PRACTICE_SLUGS } from './Lesson.constants';

export class StudyLessonParamsDto {
  @ApiProperty({ example: 'uuid-de-la-leccion' })
  @IsString()
  lessonId: string;
}

export class StudySlugParamsDto extends StudyLessonParamsDto {
  @ApiProperty({ enum: PRACTICE_SLUGS, example: 'metronomo' })
  @IsIn(PRACTICE_SLUGS)
  slug: string;
}
