import { applyD1Migrations, env, reset } from "cloudflare:test";
import { beforeEach } from "vitest";

// どのテストも、定義だけが入った空のデータベースから始める
beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
