import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./types";
import { chubbyLogout, defaultChubbyLinks, getChubbySessionSafe } from "./chubby-auth";
import { deleteUserDesigns, handleDesigns } from "./designs";
import { checkCsrf, errorJson, json } from "./util";

export class ChubbyHooks extends WorkerEntrypoint<Env> {
  async deleteUser(userId: string) {
    return deleteUserDesigns(this.env, String(userId || ""));
  }
}

async function handleAuth(request: Request, env: Env, path: string): Promise<Response | null> {
  if (path === "/api/auth/me" && request.method === "GET") {
    const cs = await getChubbySessionSafe(request, env);
    const links = cs?.links || defaultChubbyLinks(env);
    const user = cs?.user || null;
    return json({
      authenticated: Boolean(user),
      user,
      links,
    });
  }

  if (path === "/api/auth/logout" && request.method === "POST") {
    try {
      await chubbyLogout(request, env);
    } catch (err) {
      console.error("chubbyedu logout error", err);
    }
    return json({ ok: true });
  }

  return null;
}

async function serveAsset(request: Request, env: Env, assetPath: string): Promise<Response> {
  const url = new URL(assetPath, request.url);
  const res = await env.ASSETS.fetch(new Request(url.toString(), { method: "GET", headers: request.headers }));
  const headers = new Headers(res.headers);
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  if (assetPath.endsWith(".html")) {
    headers.set("Cache-Control", "no-store");
  }
  return new Response(res.body, { status: res.status, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith("/api/")) {
      const csrfErr = checkCsrf(request);
      if (csrfErr) return csrfErr;

      const authRes = await handleAuth(request, env, path);
      if (authRes) return authRes;

      const designsRes = await handleDesigns(request, env, path);
      if (designsRes) return designsRes;

      return errorJson("존재하지 않는 API 경로입니다.", 404);
    }

    if (path === "/" || path === "/index.html") {
      return serveAsset(request, env, "/index.html");
    }

    if (path === "/en" || path === "/en/" || path === "/en/index.html") {
      return serveAsset(request, env, "/en/index.html");
    }

    return env.ASSETS.fetch(request);
  },
};
