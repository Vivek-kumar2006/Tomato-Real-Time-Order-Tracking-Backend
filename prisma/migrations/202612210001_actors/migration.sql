CREATE TYPE "Role" AS ENUM ('customer','restaurant','rider','admin');
CREATE TABLE "Actor" (
  id UUID PRIMARY KEY,
  role "Role" NOT NULL,
  capacity INTEGER,
  lat DOUBLE PRECISION NOT NULL CHECK(lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK(lng BETWEEN -180 AND 180),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((role='rider' AND capacity IS NOT NULL AND capacity>0)
      OR (role<>'rider' AND capacity IS NULL))
);
