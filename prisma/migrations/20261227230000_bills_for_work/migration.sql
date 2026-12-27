-- "Adobe 1099 monthly for work": a bill for work, so that every payment counts as business.
ALTER TABLE "Recurring" ADD COLUMN "isBusiness" BOOLEAN NOT NULL DEFAULT false;
