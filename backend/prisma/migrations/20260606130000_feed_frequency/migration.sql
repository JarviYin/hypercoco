-- Feed: replace the on/off boolean with a per-user cadence (hours) + a cursor.
ALTER TABLE "User" ADD COLUMN "feedIntervalHours" INTEGER;
ALTER TABLE "User" ADD COLUMN "lastFeedAt" TIMESTAMP(3);

-- Preserve existing opt-ins: anyone who had feed on defaults to a 24h cadence.
UPDATE "User" SET "feedIntervalHours" = 24 WHERE "feedEnabled" = true;

ALTER TABLE "User" DROP COLUMN "feedEnabled";
