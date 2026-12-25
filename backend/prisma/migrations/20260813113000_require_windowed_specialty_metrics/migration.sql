-- userFillsByTime is retained at only 10,000 recent fills. Prior trusted-v2
-- rows could have been calculated from a truncated single page, so they must
-- never remain eligible while the windowed reader backfills deterministic data.
UPDATE "TraderSpecialty"
SET
    "metricVersion" = 'legacy',
    "scoreStatus" = 'legacy',
    "status" = 'observing',
    "score" = 0,
    "partialSample" = true,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "metricVersion" <> 'windowed-v3';

UPDATE "SmartMoney"
SET "specialtiesSyncedAt" = NULL;
