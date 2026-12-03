-- E7: tipo de lugar elegido al registrar un VENUE; no nulo = el paso "venue" del onboarding sigue pendiente.
ALTER TABLE "Institution" ADD COLUMN "pendingVenueKind" "VenueKind";
