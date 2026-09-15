import {
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import {
  BLOCK_LIMITS,
  ChaptersBlock,
  QuotesBlock,
  TextBlock,
} from 'src/modules/book-reviews/BookReview.interface';

const TEXT_TYPES = ['SUMMARY', 'REVIEW', 'NOTES'];

// Un número de página o de capítulo no es negativo ni de siete cifras.
const PAGE_MAX = 9_999;
const CHAPTER_NUMBER_MAX = 9_999;

/** Un objeto de verdad: ni `null`, ni un arreglo (`typeof [] === 'object'`). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Ninguna clave de más: el objeto solo puede tener las claves permitidas. */
function hasOnlyKeys(obj: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(obj).every((key) => keys.includes(key));
}

function isString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength;
}

function isOptionalString(value: unknown, maxLength: number): boolean {
  return value === undefined || isString(value, maxLength);
}

function isInt(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function isOptionalInt(value: unknown, min: number, max: number): boolean {
  return value === undefined || isInt(value, min, max);
}

function isText(block: Record<string, unknown>): boolean {
  return (
    hasOnlyKeys(block, ['id', 'type', 'title', 'text']) &&
    TEXT_TYPES.includes(block.type as string) &&
    isString(block.id, BLOCK_LIMITS.id) &&
    isString(block.title, BLOCK_LIMITS.title) &&
    isString(block.text, BLOCK_LIMITS.text)
  );
}

function isQuoteItem(item: unknown): boolean {
  return (
    isRecord(item) &&
    hasOnlyKeys(item, ['text', 'page', 'note']) &&
    isString(item.text, BLOCK_LIMITS.quoteText) &&
    isOptionalInt(item.page, 0, PAGE_MAX) &&
    isOptionalString(item.note, BLOCK_LIMITS.note)
  );
}

function isQuote(block: Record<string, unknown>): boolean {
  return (
    hasOnlyKeys(block, ['id', 'type', 'title', 'items']) &&
    block.type === 'QUOTES' &&
    isString(block.id, BLOCK_LIMITS.id) &&
    isString(block.title, BLOCK_LIMITS.title) &&
    Array.isArray(block.items) &&
    block.items.length <= BLOCK_LIMITS.quotes &&
    block.items.every(isQuoteItem)
  );
}

function isChapterItem(item: unknown): boolean {
  return (
    isRecord(item) &&
    hasOnlyKeys(item, ['number', 'title', 'text']) &&
    isInt(item.number, 0, CHAPTER_NUMBER_MAX) &&
    isString(item.title, BLOCK_LIMITS.title) &&
    isString(item.text, BLOCK_LIMITS.chapterText)
  );
}

function isChapter(block: Record<string, unknown>): boolean {
  return (
    hasOnlyKeys(block, ['id', 'type', 'title', 'items']) &&
    block.type === 'CHAPTERS' &&
    isString(block.id, BLOCK_LIMITS.id) &&
    isString(block.title, BLOCK_LIMITS.title) &&
    Array.isArray(block.items) &&
    block.items.length <= BLOCK_LIMITS.chapters &&
    block.items.every(isChapterItem)
  );
}

/**
 * Cuenta los caracteres "de contenido" de un bloque ya validado (título +
 * texto). Es lo que alimenta el techo global: los topes por campo acotan una
 * celda, esto acota la fila entera.
 */
function countChars(block: Record<string, unknown>): number {
  switch (block.type as string) {
    case 'SUMMARY':
    case 'REVIEW':
    case 'NOTES': {
      const b = block as unknown as TextBlock;
      return b.title.length + b.text.length;
    }
    case 'QUOTES': {
      const b = block as unknown as QuotesBlock;
      return (
        b.title.length +
        b.items.reduce(
          (sum, item) => sum + item.text.length + (item.note?.length ?? 0),
          0,
        )
      );
    }
    case 'CHAPTERS': {
      const b = block as unknown as ChaptersBlock;
      return (
        b.title.length +
        b.items.reduce(
          (sum, item) => sum + item.title.length + item.text.length,
          0,
        )
      );
    }
    default:
      return 0;
  }
}

@ValidatorConstraint({ name: 'reviewBlocks' })
export class ReviewBlocksConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (!Array.isArray(value)) return false;
    if (value.length > BLOCK_LIMITS.blocks) return false;

    const ids = new Set<string>();
    let totalChars = 0;

    for (const block of value) {
      if (!isRecord(block)) return false;

      let isKnownBlock: boolean;
      switch (block.type as string) {
        case 'SUMMARY':
        case 'REVIEW':
        case 'NOTES':
          isKnownBlock = isText(block);
          break;
        case 'QUOTES':
          isKnownBlock = isQuote(block);
          break;
        case 'CHAPTERS':
          isKnownBlock = isChapter(block);
          break;
        default:
          // Lista blanca: un `type` desconocido se rechaza, nunca se guarda
          // "por si acaso".
          return false;
      }
      if (!isKnownBlock) return false;

      const id = block.id as string;
      if (ids.has(id)) return false;
      ids.add(id);

      totalChars += countChars(block);
      if (totalChars > BLOCK_LIMITS.totalChars) return false;
    }

    return true;
  }

  defaultMessage(): string {
    return (
      'El contenido de la reseña no es válido: revisá que cada bloque tenga ' +
      'un tipo permitido, solo las claves esperadas, un `id` único y que no ' +
      'se pasen los límites de tamaño.'
    );
  }
}
