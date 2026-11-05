-- AB#83: intentos fallidos por código de verificación. Al llegar al tope el
-- código se anula y verify-code responde 429.
ALTER TABLE "VerificationCodes" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
