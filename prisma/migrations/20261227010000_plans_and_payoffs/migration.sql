-- "tv 1000 in 3 payments": what is left of the 1000, so that the last payment is
-- right to the cent and paying more than an instalment counts.
ALTER TABLE "Recurring" ADD COLUMN "planLeft" DOUBLE PRECISION;

-- Paying off a credit card settles the card's bill too. Taking that payment back
-- opens the bill again, as it does for an expense.
ALTER TABLE "Transfer" ADD COLUMN "recurringId" TEXT,
ADD COLUMN "billChange" JSONB;

-- An instalment that is a bill counts as spent, and makes the loan smaller as well.
ALTER TABLE "Receipt" ADD COLUMN "loanId" TEXT;

ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_recurringId_fkey" FOREIGN KEY ("recurringId") REFERENCES "Recurring"("id") ON DELETE SET NULL ON UPDATE CASCADE;
