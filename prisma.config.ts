import "dotenv/config";
import { defineConfig, env } from "prisma/config";

// Migrações rodam com a role dona do schema. A aplicação usa DATABASE_URL (role sem posse).
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: env("DATABASE_URL_MIGRATE"),
  },
});
