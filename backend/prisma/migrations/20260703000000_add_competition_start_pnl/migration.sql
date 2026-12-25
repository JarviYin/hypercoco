-- T16 fix: freeze the period-start cumulative PnL anchor so a 31-day monthly
-- competition still settles correctly after the start ages out of HL's rolling
-- "month" portfolio window. Captured on HL's STABLE allTime baseline while the
-- start is still inside a fine window, then reused at settlement.
-- NULLABLE, no default, no backfill: existing rows capture on the next refresh
-- tick (which happens while the current period's start is still in-window).
ALTER TABLE "CompetitionEntry" ADD COLUMN "startPnlUsd" DECIMAL(20,4);
