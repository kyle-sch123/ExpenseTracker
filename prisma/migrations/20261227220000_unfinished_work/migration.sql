-- A message is kept until it is answered, so a restart or a moment without the database
-- loses nothing. What was answered before has nothing left to do.
ALTER TABLE "ProcessedMessage"
    ADD COLUMN "content" JSONB,
    ADD COLUMN "seenAt" TIMESTAMP(3),
    ADD COLUMN "changedAt" TIMESTAMP(3),
    ADD COLUMN "tries" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "ProcessedMessage_seenAt_idx" ON "ProcessedMessage"("seenAt");

-- A job that was cut off is done again. Those that are in here already were not.
ALTER TABLE "JobRun" ADD COLUMN "isDone" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "JobRun" ALTER COLUMN "isDone" SET DEFAULT false;
