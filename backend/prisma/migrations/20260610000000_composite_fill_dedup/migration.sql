-- HL fill tids are only unique WITHIN a single user's fill stream. The old
-- global UNIQUE silently dropped a fill whose tid collided across users. Switch
-- both dedup keys to user-scoped composites. Existing rows all have globally-
-- unique tids (collisions were rejected on insert), so they satisfy the new
-- composite trivially and this migration applies without violation.

-- UserFill: hlFillTid global unique -> (userId, hlFillTid)
DROP INDEX "UserFill_hlFillTid_key";
CREATE UNIQUE INDEX "UserFill_userId_hlFillTid_key" ON "UserFill"("userId", "hlFillTid");

-- Rebate: fillTid global unique -> (refereeAddress, fillTid)
DROP INDEX "Rebate_fillTid_key";
CREATE UNIQUE INDEX "Rebate_refereeAddress_fillTid_key" ON "Rebate"("refereeAddress", "fillTid");
