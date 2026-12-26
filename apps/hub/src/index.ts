import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { ingest } from "./api/ingest.ts";
import { internal } from "./api/internal.ts";
import { HubError, httpStatus } from "./errors.ts";
import { handleMcp } from "./mcp/index.ts";
import { requireOwner } from "./middleware/access.ts";
import { requireToken, type TokenEnv } from "./middleware/token.ts";
import { ui } from "./ui/index.tsx";

const app = new Hono<TokenEnv>();

app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'"],
      formAction: ["'self'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: "DENY",
    // no-referrerにすると、自分の画面からの送信でもOriginがnullになる
    referrerPolicy: "same-origin",
  }),
);

// プログラムからの入口。固定トークンで確かめ、知らない経路もここで終える
app.use("/mcp", requireToken("agent", "reviewer"));
app.all("/mcp", (c) => handleMcp(c.req.raw, c.env.DB, c.get("principal")));
app.use("/api/internal/*", requireToken("curator"));
app.route("/api/internal", internal);
app.all("/api/internal/*", (c) => c.notFound());
app.use("/api/ingest/*", requireToken("ingest"));
app.route("/api/ingest", ingest);
app.all("/api/ingest/*", (c) => c.notFound());

// 残りはすべてオーナー専用。経路を足し忘れても、外からは見えない
app.use(requireOwner);
app.route("/", ui);

app.notFound((c) => c.json({ error: { code: "NOT_FOUND" } }, 404));
app.onError((error, c) => {
  if (error instanceof HubError) {
    return c.json({ error: { code: error.code, message: error.message } }, httpStatus(error));
  }
  console.error(error);
  return c.json({ error: { code: "INTERNAL" } }, 500);
});

export default app;
