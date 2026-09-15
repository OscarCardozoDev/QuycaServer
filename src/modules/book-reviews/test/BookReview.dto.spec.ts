import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateBookReviewDto, CreateBookReviewDto } from '../BookReview.dto';
import type { ReviewBlock } from '../BookReview.interface';

describe('BookReview DTOs', () => {
  describe('UpdateBookReviewDto con blocks válido', () => {
    it('debe pasar sin errores de validación', async () => {
      const validBlocks: ReviewBlock[] = [
        {
          id: 'block-1',
          type: 'SUMMARY',
          title: 'Resumen general',
          text: 'Este es un resumen de la novela que lemos en tres semanas. Trata sobre un personaje que descubre un misterio en su pueblo.',
        },
        {
          id: 'block-2',
          type: 'QUOTES',
          title: 'Frases favoritas',
          items: [
            {
              text: 'La vida es una aventura que espera ser vivida, no un destino que se cumple.',
              page: 45,
              note: 'Cita inspiradora del protagonista',
            },
            {
              text: 'En los momentos oscuros, la esperanza es nuestra única brújula.',
              page: 89,
            },
          ],
        },
      ];

      const dto = plainToInstance(UpdateBookReviewDto, {
        rating: 4,
        blocks: validBlocks,
      });

      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });
  });

  describe('UpdateBookReviewDto con blocks inválido (type no permitido)', () => {
    it('debe fallar la validación con error en blocks', async () => {
      const invalidBlocks = [
        {
          id: 'x',
          type: 'PERSONAJES', // Tipo no permitido
          title: 'a',
          text: 'b',
        },
      ];

      const dto = plainToInstance(UpdateBookReviewDto, {
        blocks: invalidBlocks,
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'blocks')).toBe(true);
    });
  });

  describe('UpdateBookReviewDto con blocks no arreglo', () => {
    it('debe fallar la validación', async () => {
      const dto = plainToInstance(UpdateBookReviewDto, {
        blocks: 'no soy un arreglo',
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'blocks')).toBe(true);
    });
  });

  describe('UpdateBookReviewDto sin blocks', () => {
    it('debe pasar sin errores (blocks es opcional)', async () => {
      const dto = plainToInstance(UpdateBookReviewDto, {
        rating: 3,
      });

      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });
  });

  describe('UpdateBookReviewDto con rating fuera de rango', () => {
    it('debe fallar con rating = 6', async () => {
      const dto = plainToInstance(UpdateBookReviewDto, {
        rating: 6,
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'rating')).toBe(true);
    });

    it('debe pasar con rating = 3', async () => {
      const dto = plainToInstance(UpdateBookReviewDto, {
        rating: 3,
      });

      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });
  });

  describe('UpdateBookReviewDto con status inválido', () => {
    it('debe fallar con status = APROBADA', async () => {
      const dto = plainToInstance(UpdateBookReviewDto, {
        status: 'APROBADA',
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'status')).toBe(true);
    });

    it('debe pasar con status = DRAFT', async () => {
      const dto = plainToInstance(UpdateBookReviewDto, {
        status: 'DRAFT',
      });

      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });
  });

  describe('CreateBookReviewDto con bookId requerido', () => {
    it('debe fallar sin bookId', async () => {
      const dto = plainToInstance(CreateBookReviewDto, {
        rating: 3,
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'bookId')).toBe(true);
    });

    it('debe pasar con bookId válido', async () => {
      const dto = plainToInstance(CreateBookReviewDto, {
        bookId: 'uuid-valido',
        rating: 3,
      });

      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });
  });

  describe('CreateBookReviewDto con bloques complejos', () => {
    it('debe pasar con bloques de capítulos', async () => {
      const blocks: ReviewBlock[] = [
        {
          id: 'chapters-1',
          type: 'CHAPTERS',
          title: 'Resumen por capítulo',
          items: [
            {
              number: 1,
              title: 'El inicio',
              text: 'En el primer capítulo se presenta el escenario y los personajes principales de la historia.',
            },
            {
              number: 2,
              title: 'El conflicto',
              text: 'El protagonista enfrenta su primer gran desafío que lo llevará a tomar decisiones cruciales.',
            },
          ],
        },
      ];

      const dto = plainToInstance(CreateBookReviewDto, {
        bookId: 'uuid-valido',
        blocks,
      });

      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });
  });
});
