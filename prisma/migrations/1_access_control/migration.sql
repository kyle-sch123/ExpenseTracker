-- Admin-gated registration, durable chat sessions, webhook dedup, daily usage.
-- These changes were applied to production by hand before migrations were
-- committed, so every statement must be safe to run a second time.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "role" TEXT NOT NULL DEFAULT 'user';
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "welcomed" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "Session" (
    "phone" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("phone")
);

CREATE TABLE IF NOT EXISTS "ProcessedMessage" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "UsageDaily" (
    "phone" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "UsageDaily_pkey" PRIMARY KEY ("phone","date")
);
