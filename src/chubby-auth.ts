import type { ChubbyLinks, ChubbySessionPayload, Env } from "./types";

export const DEFAULT_AUTH_ORIGIN = "https://auth.chubbyedu.com";

export interface ChubbySession extends ChubbySessionPayload {
  level(product: string): string;
  loginUrl(returnTo: string): string;
  googleUrl(returnTo: string): string;
}

const cache = new WeakMap<Request, Promise<ChubbySession>>();

export function defaultChubbyLinks(env?: Env): ChubbyLinks {
  const origin = env?.CHUBBY_AUTH_ORIGIN || DEFAULT_AUTH_ORIGIN;
  return {
    login: `${origin}/login`,
    google: `${origin}/login/google`,
    account: `${origin}/account`,
    logout: `${origin}/logout`,
    plans: "https://chubbyedu.com/#plans",
    hub: "https://chubbyedu.com/",
  };
}

function wrap(payload: ChubbySessionPayload): ChubbySession {
  return {
    ...payload,
    level(product: string) {
      return payload.access?.[product]?.level || (payload.user ? "member" : "guest");
    },
    loginUrl(returnTo: string) {
      return `${payload.links.login}?return=${encodeURIComponent(returnTo)}`;
    },
    googleUrl(returnTo: string) {
      const base = payload.links.google || payload.links.login.replace(/\/login$/, "/login/google");
      return `${base}?return=${encodeURIComponent(returnTo)}`;
    },
  };
}

export function hasChubbyCookie(request: Request): boolean {
  const cookie = request.headers.get("Cookie") || "";
  return /(?:^|;\s*)(?:__Secure-)?chubby_sid=/.test(cookie);
}

export async function getChubbySession(request: Request, env: Env): Promise<ChubbySession> {
  const cached = cache.get(request);
  if (cached) return cached;

  const promise = (async () => {
    const cookie = request.headers.get("Cookie") || "";
    if (!/(?:^|;\s*)(?:__Secure-)?chubby_sid=/.test(cookie)) {
      return wrap({
        user: null,
        access: {},
        products: {},
        links: defaultChubbyLinks(env),
      });
    }

    if (env.CHUBBY_AUTH && typeof env.CHUBBY_AUTH.session === "function") {
      const country = typeof request.cf?.country === "string" ? request.cf.country : undefined;
      return wrap(await env.CHUBBY_AUTH.session(cookie, country));
    }

    const origin = env.CHUBBY_AUTH_ORIGIN || DEFAULT_AUTH_ORIGIN;
    const response = await fetch(`${origin}/api/session`, {
      headers: { Cookie: cookie, Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`ChubbyEdu auth ${response.status}`);
    return wrap((await response.json()) as ChubbySessionPayload);
  })();

  cache.set(request, promise);
  return promise;
}

export async function getChubbySessionSafe(request: Request, env: Env): Promise<ChubbySession | null> {
  try {
    return await getChubbySession(request, env);
  } catch (err) {
    console.error("chubbyedu auth error", err);
    return null;
  }
}

export async function chubbyLogout(request: Request, env: Env): Promise<void> {
  const cookie = request.headers.get("Cookie") || "";
  if (!/(?:^|;\s*)(?:__Secure-)?chubby_sid=/.test(cookie)) return;
  if (env.CHUBBY_AUTH && typeof env.CHUBBY_AUTH.logout === "function") {
    await env.CHUBBY_AUTH.logout(cookie);
    return;
  }
  const origin = env.CHUBBY_AUTH_ORIGIN || DEFAULT_AUTH_ORIGIN;
  await fetch(`${origin}/logout`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: cookie,
      Origin: new URL(request.url).origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "return=",
  });
}
