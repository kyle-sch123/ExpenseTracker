-- "undo" after deleting an expense brings it back, with its slip, its lines and what
-- people owe for it. What was deleted is kept here for a few days, and then erased.
CREATE TABLE "Removed" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "files" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Removed_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Removed_userId_createdAt_idx" ON "Removed"("userId", "createdAt");
CREATE INDEX "Removed_createdAt_idx" ON "Removed"("createdAt");

ALTER TABLE "Removed" ADD CONSTRAINT "Removed_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- As on every other table: only the server gets in, not the public API of Supabase.
ALTER TABLE "Removed" ENABLE ROW LEVEL SECURITY;
