-- A credit card has a limit, a day its statement closes and a day it must be paid by.
ALTER TABLE "Account" ADD COLUMN "creditLimit" DOUBLE PRECISION,
ADD COLUMN "statementDay" INTEGER,
ADD COLUMN "dueDay" INTEGER;
