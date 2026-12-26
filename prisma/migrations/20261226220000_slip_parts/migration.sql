-- One slip divided over several categories.

-- AlterTable
ALTER TABLE "Receipt" ADD COLUMN     "slipId" TEXT,
ADD COLUMN     "slipTotal" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "ReceiptItem" ADD COLUMN     "category" TEXT;

-- CreateIndex
CREATE INDEX "Receipt_slipId_idx" ON "Receipt"("slipId");

