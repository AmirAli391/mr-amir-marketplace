import { httpServerHandler } from "cloudflare:node";

let runtimePromise;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isApiRequest = url.pathname.startsWith("/api/") || url.pathname === "/health";

    if (!isApiRequest) {
      return env.ASSETS.fetch(request);
    }

    if (!env.HYPERDRIVE?.connectionString) {
      return Response.json(
        { error: "PostgreSQL is not connected yet. Configure a Cloudflare Hyperdrive binding." },
        { status: 503 }
      );
    }
    if (!env.SESSION_SECRET) {
      return Response.json(
        { error: "SESSION_SECRET is not configured in Worker secrets." },
        { status: 503 }
      );
    }

    if (!runtimePromise) {
      process.env.CLOUDFLARE_WORKER = "true";
      process.env.NODE_ENV = "production";
      process.env.DATABASE_URL = env.HYPERDRIVE.connectionString;
      process.env.SESSION_SECRET = env.SESSION_SECRET;
      process.env.CORS_ORIGINS = env.CORS_ORIGINS || url.origin;
      process.env.ZARINPAL_SANDBOX = env.ZARINPAL_SANDBOX || "true";
      process.env.ZARINPAL_MERCHANT_ID = env.ZARINPAL_MERCHANT_ID || "";
      process.env.APP_BASE_URL = env.APP_BASE_URL || url.origin;

      runtimePromise = import("./server.js").then(async ({ app, dbReady }) => {
        await dbReady;
        app.listen(3000);
        return httpServerHandler({ port: 3000 });
      });
    }

    try {
      const handler = await runtimePromise;
      return handler.fetch(request, env, ctx);
    } catch (error) {
      console.error("Mr.Amir Worker API initialization failed:", error);
      runtimePromise = undefined;
      return Response.json({ error: "API initialization failed. Check Worker logs and database binding." }, { status: 503 });
    }
  }
};
