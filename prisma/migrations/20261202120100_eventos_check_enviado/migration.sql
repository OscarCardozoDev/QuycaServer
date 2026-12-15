-- Un evento enviado tiene fecha y descripción; solo el borrador puede no tenerlas.
ALTER TABLE "Events" ADD CONSTRAINT "events_submitted_complete"
  CHECK ("status" = 'DRAFT' OR ("startDate" IS NOT NULL AND "description" IS NOT NULL));
