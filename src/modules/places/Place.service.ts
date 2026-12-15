import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { placeName } from './place-name';

export interface PlaceDepartment {
  id: number;
  name: string;
  townships: { id: number; name: string }[];
}

@Injectable()
export class PlaceService {
  // ponytail: el catálogo no cambia sin migración; se carga una vez por proceso.
  private cache: Promise<PlaceDepartment[]> | null = null;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Departamentos con sus municipios, ordenados por nombre. */
  all(): Promise<PlaceDepartment[]> {
    this.cache ??= this.load().catch((err: unknown) => {
      this.cache = null;
      throw err;
    });
    return this.cache;
  }

  private async load(): Promise<PlaceDepartment[]> {
    const rows = await this.prisma.department.findMany({
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        townships: { select: { id: true, name: true } },
      },
    });
    return rows.map((d) => ({
      id: d.id,
      name: d.name,
      townships: d.townships
        .map((t) => ({ id: t.id, name: placeName(t.name) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'es')),
    }));
  }
}
