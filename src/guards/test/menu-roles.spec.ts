import 'reflect-metadata';
import { CONTEXT_ROLE_KEY } from 'src/decorators/context-role.decorator';
import { ProductController } from 'src/modules/products/Product.controller';
import { ClassesController } from 'src/modules/classes/Classes.controller';
import { EventController } from 'src/modules/events/Event.controller';
import { BookController } from 'src/modules/book-reviews/Book.controller';
import { BookReviewController } from 'src/modules/book-reviews/BookReview.controller';

/**
 * El contrato de roles que el sidebar da por cierto.
 *
 * `UstaGallery/src/lib/menu.ts` decide qué entrada ve cada rol a partir de esta
 * lista. Si alguien afloja o aprieta un @RequireContextRole sin pasar por la
 * matriz, el menú queda ofreciendo pantallas que devuelven 403 --que es
 * exactamente el bug que la matriz vino a cerrar.
 *
 * Ver documentacion/Raw/Specs/2026-08-23-matriz-de-permisos-design.md §6.
 */
const rolesOf = (handler: unknown) =>
  (Reflect.getMetadata(CONTEXT_ROLE_KEY, handler as object) as string[]) ?? [];

describe('contrato de roles del menú', () => {
  describe('obras: quien aprende produce', () => {
    it.each([
      ['create', ProductController.prototype.create],
      ['update', ProductController.prototype.update],
    ])('%s admite a los cuatro roles que producen', (_name, handler) => {
      expect(rolesOf(handler).sort()).toEqual(
        ['independent', 'institutional', 'self-taught', 'student'].sort(),
      );
    });

    it.each([
      ['approveManyProducts', ProductController.prototype.approveManyProducts],
      ['updateProductStatus', ProductController.prototype.updateProductStatus],
    ])('%s lo hace el docente, no el alumno ni el director', (_name, handler) => {
      const roles = rolesOf(handler);
      // `quyca_curator`: en quyca-platform revisa las obras de los autodidactas.
      // El director no aprueba: modera lo publicado (`products.moderate`).
      expect(roles.sort()).toEqual(['institutional', 'quyca_curator'].sort());
      expect(roles).not.toContain('student');
      expect(roles).not.toContain('self-taught');
    });
  });

  describe('biblioteca: es de quien aprende, y es privada', () => {
    // El sidebar usa `LEARNER` (`['STUDENT', 'SELF-TAUGHT']`) en la entrada
    // `biblioteca` de `QuycaClient/src/lib/menu.ts`. Esto es el otro extremo
    // del contrato: si alguien afloja o aprieta el guard, el menú queda
    // ofreciendo una pantalla que devuelve 403 --o peor, escondiendo una que
    // sí funciona, que es el bug de 2026-08-11.
    //
    // Acá el decorador va en la CLASE y no por método, porque los ocho
    // endpoints del módulo tienen el mismo gate. `ContextRoleGuard` lo
    // resuelve con `getAllAndOverride([getHandler(), getClass()])`, así que
    // protege igual; por eso este test lee la clase y no el prototipo.
    const LEARNER = ['self-taught', 'student'];

    it.each([
      ['reseñas', BookReviewController],
      ['libros', BookController],
    ])('%s: lo ve quien aprende, nadie más', (_name, controller) => {
      expect(rolesOf(controller).sort()).toEqual(LEARNER);
    });

    it('corregir el titulo o el autor de un libro NO lo hace el alumno', () => {
      // `PATCH /books/:uid/identity` es la excepcion del modulo: lleva su
      // propio @RequireContextRole de METODO, que pisa al de la clase. El
      // titulo y el autor los comparten todos los que reseñaron ese libro.
      const roles = rolesOf(BookController.prototype.updateIdentity);

      expect(roles.sort()).toEqual(
        ['director', 'subdirector', 'independent', 'institutional'].sort(),
      );
      expect(roles).not.toContain('student');
      expect(roles).not.toContain('self-taught');
    });

    it('buscar libros lo hacen los siete roles', () => {
      // El alumno la usa como autocompletado; el docente y la institucion,
      // para encontrar el libro que van a corregir. Sin esta ampliacion la
      // pantalla de correccion recibe 403 en su propia busqueda.
      expect(rolesOf(BookController.prototype.search).sort()).toEqual(
        ['director', 'subdirector', 'independent', 'institutional', 'self-taught', 'student'].sort(),
      );
    });

    it('completar genero o paginas SI lo hace el alumno', () => {
      // El otro lado del par: sin decorador de metodo, `updateOne` hereda el
      // de la clase. Si alguien se lo pone, este test lo caza.
      expect(rolesOf(BookController.prototype.updateOne)).toEqual([]);
      expect(rolesOf(BookController).sort()).toEqual(LEARNER);
    });

    it('la biblioteca NO la administra la institución', () => {
      const roles = rolesOf(BookReviewController);
      expect(roles).not.toContain('director');
      expect(roles).not.toContain('subdirector');
      expect(roles).not.toContain('institutional');
    });
  });

  describe('clases', () => {
    it('marca asistencia quien aprende, no quien la toma', () => {
      const roles = rolesOf(ClassesController.prototype.attend);
      expect(roles.sort()).toEqual(['independent', 'self-taught', 'student'].sort());
      expect(roles).not.toContain('institutional');
      expect(roles).not.toContain('director');
    });
  });

  describe('eventos', () => {
    it('la cola de revisión es de la institución: el docente crea, no audita', () => {
      // `quyca_manager`: los eventos de quyca-platform los revisa el Gestor cultural.
      expect(rolesOf(EventController.prototype.getAll).sort()).toEqual(
        ['director', 'subdirector', 'quyca_manager'].sort(),
      );
    });

    it('crear evento: director, subdirector, docente y Gerente de espacio', () => {
      expect(rolesOf(EventController.prototype.create).sort()).toEqual(
        ['director', 'subdirector', 'institutional', 'venue_manager'].sort(),
      );
    });
  });
});
