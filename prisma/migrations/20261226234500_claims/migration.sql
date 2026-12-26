-- What others pay back of an expense does not count as its owner's spending.
ALTER TABLE "Debt" ADD COLUMN "isClaim" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Receipt" ADD COLUMN "paidBack" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN "paidBackHome" DOUBLE PRECISION NOT NULL DEFAULT 0;
