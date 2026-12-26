-- Who started the run, so AI credits can be attributed after the HTTP request is gone.
ALTER TABLE "extraction_runs" ADD COLUMN "triggeredById" TEXT;
