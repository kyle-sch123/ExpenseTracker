-- Bills that come every few weeks or months, part payments that can be taken
-- back, and budgets that carry over from a chosen day.

-- AlterTable
ALTER TABLE "Budget" ADD COLUMN     "carried" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "carryFrom" TEXT;

-- AlterTable
ALTER TABLE "Receipt" ADD COLUMN     "billChange" JSONB;

-- AlterTable
ALTER TABLE "Recurring" ADD COLUMN     "interval" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "paidSoFar" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- The rate per kilometre follows from the tax year (src/config/tax.js), so it is
-- no longer kept with each trip.
-- AlterTable
ALTER TABLE "Trip" DROP COLUMN "ratePerKm";
