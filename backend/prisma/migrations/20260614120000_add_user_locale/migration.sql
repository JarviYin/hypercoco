-- Per-user UI/message language ('en' | 'zh') for the bilingual Telegram bot +
-- AI replies. NULLABLE on purpose: existing rows stay NULL and resolve to their
-- live Telegram language_code at runtime (so the founder's CN testers keep
-- Chinese); only an explicit bind writes a value. No backfill, no default.
ALTER TABLE "User" ADD COLUMN "locale" TEXT;
