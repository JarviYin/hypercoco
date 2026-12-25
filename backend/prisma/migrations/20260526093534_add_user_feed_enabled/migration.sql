-- Phase 3: daily macro/news feed opt-in flag. Default false so existing
-- users don't get spammed; they explicitly opt in via /feed_on.
ALTER TABLE "User" ADD COLUMN "feedEnabled" BOOLEAN NOT NULL DEFAULT false;
