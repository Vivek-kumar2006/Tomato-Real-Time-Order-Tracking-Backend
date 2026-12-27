ALTER TABLE "Order" ADD COLUMN "batchId" UUID, ADD COLUMN "batchStop" INTEGER,
  ADD CONSTRAINT "Order_batch_check" CHECK (
    ("batchId" IS NULL AND "batchStop" IS NULL) OR
    ("batchId" IS NOT NULL AND "batchStop" IS NOT NULL AND "batchStop" IN (1,2) AND "riderId" IS NOT NULL)
  );
CREATE UNIQUE INDEX "Order_batchId_batchStop_key" ON "Order"("batchId","batchStop");
CREATE INDEX "Order_restaurantId_status_riderId_idx" ON "Order"("restaurantId","status","riderId");
ALTER TABLE "Offer" ADD COLUMN "surge" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "searchRadius" INTEGER;
