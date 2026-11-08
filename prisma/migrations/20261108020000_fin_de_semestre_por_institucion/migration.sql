-- AB#544: cada institución fija el fin de su semestre. Null = el valor por defecto
-- de SEMESTER_END_DATE, así ninguna institución cambia de comportamiento.
ALTER TABLE "Institution" ADD COLUMN "semesterEndDate" DATE;
