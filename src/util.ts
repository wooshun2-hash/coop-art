export function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extra,
    },
  });
}

export function errorJson(message: string, status = 400): Response {
  return json({ error: message }, status);
}

export async function readJsonBody<T = Record<string, unknown>>(
  request: Request,
  maxBytes = 1_600_000
): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > maxBytes) {
    return {
      ok: false,
      res: errorJson("저장할 도안 용량이 너무 큽니다. 이미지 크기를 조금 줄여서 다시 시도해 주세요.", 413),
    };
  }
  try {
    const text = await request.text();
    if (text.length > maxBytes) {
      return {
        ok: false,
        res: errorJson("저장할 도안 용량이 너무 큽니다. 이미지 크기를 조금 줄여서 다시 시도해 주세요.", 413),
      };
    }
    const data = JSON.parse(text) as T;
    return { ok: true, data };
  } catch {
    return { ok: false, res: errorJson("잘못된 요청 형식입니다.", 400) };
  }
}

export function checkCsrf(request: Request): Response | null {
  if (request.method === "GET" || request.method === "HEAD") return null;
  if (request.headers.get("X-Requested-With") !== "fetch") {
    return errorJson("잘못된 요청 헤더입니다.", 403);
  }
  const origin = request.headers.get("Origin");
  if (origin) {
    const reqOrigin = new URL(request.url).origin;
    if (origin !== reqOrigin) {
      return errorJson("허용되지 않은 요청 출처입니다.", 403);
    }
  }
  return null;
}

export function isValidImageDataUrl(value: unknown, maxLen: number): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > maxLen) return false;
  return /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}
