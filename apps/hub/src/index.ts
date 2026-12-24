import { Hono } from "hono";
import { requireToken, type TokenEnv } from "./middleware/token.ts";

const app = new Hono<TokenEnv>();

app.use("/mcp", requireToken("agent"));
app.use("/api/internal/*", requireToken("curator"));
app.use("/api/ingest/*", requireToken("ingest"));

app.notFound((c) => c.json({ error: { code: "NOT_FOUND" } }, 404));
app.onError((error, c) => {
  console.error(error);
  return c.json({ error: { code: "INTERNAL" } }, 500);
});

export default app;
