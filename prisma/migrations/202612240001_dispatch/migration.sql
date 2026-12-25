CREATE TYPE "OfferState" AS ENUM ('OPEN','ACCEPTED','EXPIRED');
CREATE TABLE "Offer" (
  id UUID PRIMARY KEY,
  "orderId" UUID NOT NULL REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "riderId" UUID NOT NULL REFERENCES "Actor"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  state "OfferState" NOT NULL DEFAULT 'OPEN',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL DEFAULT (clock_timestamp()+interval '30 seconds'),
  "acceptedAt" TIMESTAMPTZ(3),
  CHECK ((state='ACCEPTED')=("acceptedAt" IS NOT NULL)),
  CHECK ("acceptedAt" IS NULL OR "acceptedAt"<"expiresAt")
);
CREATE UNIQUE INDEX one_open_offer ON "Offer"("orderId") WHERE state='OPEN';
CREATE UNIQUE INDEX one_accepted_offer ON "Offer"("orderId") WHERE state='ACCEPTED';
CREATE INDEX "Offer_riderId_state_expiresAt_idx" ON "Offer"("riderId",state,"expiresAt");
CREATE INDEX "Offer_orderId_createdAt_idx" ON "Offer"("orderId","createdAt");
CREATE INDEX ready_without_rider ON "Order"(id) WHERE status='READY' AND "riderId" IS NULL;
CREATE INDEX pending_jobs ON "Outbox"(id) WHERE "publishedAt" IS NULL;
