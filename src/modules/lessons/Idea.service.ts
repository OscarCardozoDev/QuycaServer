import {
  ForbiddenException, HttpException, HttpStatus, Inject, Injectable, NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { LessonService } from './Lesson.service';
import type { CreateIdeaDto, UpdateIdeaDto } from './Idea.dto';

export const IDEA_EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Tope de publicación POR PERSONA, no por IP. `@Throttle` no sirve acá:
 * `AccountThrottlerGuard` es APP_GUARD, corre antes que `AuthGuard` y sin
 * `body.mail` cae a la IP, así que un aula detrás de un NAT compartiría las
 * 10 ideas (ver documentacion/Decisiones/Rate-Limiting.md). Las borradas cuentan:
 * borrar no devuelve cupo.
 *
 * ponytail: es un count sin índice por `authorId`. Sirve mientras la tabla sea
 * chica; si crece, `@@index([authorId, createdAt])`.
 */
export const IDEA_RATE = { limit: 10, windowMs: 60_000 };

/** `authorId` se lee solo para calcular isMe/isLessonAuthor; `view` lo descarta. */
const ideaSelect = (userId: string) =>
  ({
    uid: true,
    authorId: true,
    anchorBlockId: true,
    text: true,
    linkUrl: true,
    createdAt: true,
    editedAt: true,
    author: { select: { name: true, lastName: true } },
    _count: { select: { hearts: true } },
    hearts: { where: { userId }, select: { ideaId: true } },
  }) as const;

type IdeaRow = {
  uid: string;
  authorId: string;
  anchorBlockId: string | null;
  text: string;
  linkUrl: string | null;
  createdAt: Date;
  editedAt: Date | null;
  author: { name: string; lastName: string };
  _count: { hearts: number };
  hearts: unknown[];
};

type Ctx = { lesson: { authorId: string; isPublic: boolean }; canEditLesson: boolean };

@Injectable()
export class IdeaService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly lessonService: LessonService,
  ) {}

  /** Todo método empieza aquí: lessonId y chapterId solo salen de esta resolución. */
  private resolve(lessonId: string, chapterUid: string, userId: string, role: string) {
    return this.lessonService.resolveChapter(lessonId, chapterUid, userId, role);
  }

  /** Forma pública de una idea. Nunca lleva ids de usuario. */
  private view(idea: IdeaRow, ctx: Ctx, userId: string) {
    const isMe = idea.authorId === userId;
    const { name, lastName } = idea.author;
    return {
      uid: idea.uid,
      anchorBlockId: idea.anchorBlockId,
      text: idea.text,
      linkUrl: idea.linkUrl,
      createdAt: idea.createdAt,
      editedAt: idea.editedAt,
      author: {
        // En el catálogo la leen otras instituciones: solo el nombre de pila.
        name: ctx.lesson.isPublic ? name.trim().split(/\s+/)[0] : `${name} ${lastName}`.trim(),
        isLessonAuthor: idea.authorId === ctx.lesson.authorId,
        isMe,
      },
      hearts: idea._count.hearts,
      likedByMe: idea.hearts.length > 0,
      canEdit: isMe && Date.now() - idea.createdAt.getTime() < IDEA_EDIT_WINDOW_MS,
      canDelete: isMe || ctx.canEditLesson,
    };
  }

  /** Una idea viva de ESTE capítulo, o 404. */
  private async find(chapterId: string, ideaUid: string, userId: string) {
    const idea = await this.prisma.lessonIdea.findFirst({
      where: { uid: ideaUid, chapterId, deletedAt: null },
      select: ideaSelect(userId),
    });
    if (!idea) throw new NotFoundException('La idea no existe');
    return idea;
  }

  async list(lessonId: string, chapterUid: string, userId: string, role: string) {
    const ctx = await this.resolve(lessonId, chapterUid, userId, role);
    const ideas = await this.prisma.lessonIdea.findMany({
      where: { chapterId: ctx.chapter.uid, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: ideaSelect(userId),
    });
    return ideas.map((i) => this.view(i, ctx, userId));
  }

  async create(lessonId: string, chapterUid: string, dto: CreateIdeaDto, userId: string, role: string) {
    const ctx = await this.resolve(lessonId, chapterUid, userId, role);
    const recent = await this.prisma.lessonIdea.count({
      where: { authorId: userId, createdAt: { gte: new Date(Date.now() - IDEA_RATE.windowMs) } },
    });
    if (recent >= IDEA_RATE.limit) {
      throw new HttpException(
        'Publicaste muchas ideas seguidas. Espera un minuto para publicar otra.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const idea = await this.prisma.lessonIdea.create({
      data: {
        lessonId: ctx.lesson.uid,
        chapterId: ctx.chapter.uid,
        authorId: userId,
        text: dto.ideaText,
        linkUrl: dto.linkUrl ?? null,
        anchorBlockId: dto.anchorBlockId ?? null,
      },
      select: ideaSelect(userId),
    });
    return this.view(idea, ctx, userId);
  }

  async update(
    lessonId: string,
    chapterUid: string,
    ideaUid: string,
    dto: UpdateIdeaDto,
    userId: string,
    role: string,
  ) {
    const ctx = await this.resolve(lessonId, chapterUid, userId, role);
    const idea = await this.find(ctx.chapter.uid, ideaUid, userId);

    if (idea.authorId !== userId) {
      throw new ForbiddenException('Solo quien escribió la idea puede editarla');
    }
    if (Date.now() - idea.createdAt.getTime() >= IDEA_EDIT_WINDOW_MS) {
      throw new ForbiddenException('Una idea solo se puede editar durante las primeras 24 horas');
    }

    const updated = await this.prisma.lessonIdea.update({
      where: { uid: idea.uid },
      data: { text: dto.ideaText, linkUrl: dto.linkUrl, editedAt: new Date() },
      select: ideaSelect(userId),
    });
    return this.view(updated, ctx, userId);
  }

  async remove(lessonId: string, chapterUid: string, ideaUid: string, userId: string, role: string) {
    const ctx = await this.resolve(lessonId, chapterUid, userId, role);
    const idea = await this.find(ctx.chapter.uid, ideaUid, userId);

    if (idea.authorId !== userId && !ctx.canEditLesson) {
      throw new ForbiddenException('No puedes borrar esta idea');
    }
    await this.prisma.lessonIdea.update({
      where: { uid: idea.uid },
      data: { deletedAt: new Date(), deletedBy: userId },
    });
  }

  async heart(lessonId: string, chapterUid: string, ideaUid: string, userId: string, role: string) {
    const ctx = await this.resolve(lessonId, chapterUid, userId, role);
    const idea = await this.find(ctx.chapter.uid, ideaUid, userId);
    await this.prisma.lessonIdeaHeart.createMany({
      data: [{ ideaId: idea.uid, userId }],
      skipDuplicates: true,
    });
  }

  async unheart(lessonId: string, chapterUid: string, ideaUid: string, userId: string, role: string) {
    const ctx = await this.resolve(lessonId, chapterUid, userId, role);
    const idea = await this.find(ctx.chapter.uid, ideaUid, userId);
    await this.prisma.lessonIdeaHeart.deleteMany({ where: { ideaId: idea.uid, userId } });
  }
}
