import type { ChubbyUser, D1Database, DesignFullRow, DesignSummaryRow, Env } from "./types";
import { getChubbySessionSafe } from "./chubby-auth";
import { clampInt, errorJson, isValidImageDataUrl, json, readJsonBody } from "./util";

const MAX_DESIGNS_PER_USER = 60;
const MAX_SOURCE_IMAGE_LEN = 750_000;
const MAX_OUTLINE_IMAGE_LEN = 750_000;
const MAX_THUMB_IMAGE_LEN = 120_000;
const MAX_SETTINGS_LEN = 16_000;

let schemaReady: Promise<void> | null = null;

function ensureSchema(db: D1Database): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.batch([
        db.prepare(`CREATE TABLE IF NOT EXISTS designs (
          id TEXT PRIMARY KEY,
          chubby_user_id TEXT NOT NULL,
          title TEXT NOT NULL,
          rows INTEGER NOT NULL DEFAULT 4,
          cols INTEGER NOT NULL DEFAULT 5,
          settings_json TEXT NOT NULL,
          source_image TEXT NOT NULL,
          outline_image TEXT NOT NULL,
          thumb_image TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_designs_user_updated ON designs(chubby_user_id, updated_at DESC)`),
      ]);
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function requireChubbyUser(
  request: Request,
  env: Env
): Promise<{ user: ChubbyUser } | { res: Response }> {
  const cs = await getChubbySessionSafe(request, env);
  if (!cs?.user) {
    return { res: errorJson("ChubbyEdu 로그인이 필요합니다.", 401) };
  }
  return { user: cs.user };
}

interface SaveDesignBody {
  title?: unknown;
  rows?: unknown;
  cols?: unknown;
  settings?: unknown;
  sourceImage?: unknown;
  outlineImage?: unknown;
  thumbImage?: unknown;
}

function validateDesignPayload(body: SaveDesignBody) {
  const rawTitle = typeof body.title === "string" ? body.title.trim() : "";
  const title = (rawTitle || "이름 없는 협동화 도안").slice(0, 80);
  const rows = clampInt(body.rows, 1, 12, 4);
  const cols = clampInt(body.cols, 1, 12, 5);

  let settingsJson = "{}";
  if (body.settings && typeof body.settings === "object") {
    settingsJson = JSON.stringify(body.settings);
    if (settingsJson.length > MAX_SETTINGS_LEN) {
      return { ok: false as const, error: "도안 설정 데이터가 너무 큽니다." };
    }
  }

  if (!isValidImageDataUrl(body.sourceImage, MAX_SOURCE_IMAGE_LEN)) {
    return { ok: false as const, error: "원본 이미지 형식이 올바르지 않거나 용량이 초과되었습니다." };
  }
  if (!isValidImageDataUrl(body.outlineImage, MAX_OUTLINE_IMAGE_LEN)) {
    return { ok: false as const, error: "테두리선 도안 이미지 형식이 올바르지 않거나 용량이 초과되었습니다." };
  }
  if (!isValidImageDataUrl(body.thumbImage, MAX_THUMB_IMAGE_LEN)) {
    return { ok: false as const, error: "미리보기 썸네일 이미지 형식이 올바르지 않습니다." };
  }

  return {
    ok: true as const,
    title,
    rows,
    cols,
    settingsJson,
    sourceImage: body.sourceImage,
    outlineImage: body.outlineImage,
    thumbImage: body.thumbImage,
  };
}

function parseSettings(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function deleteUserDesigns(env: Env, chubbyUserId: string): Promise<{ designs: number }> {
  const uid = String(chubbyUserId || "").trim();
  if (!uid) throw new Error("user id required");
  await ensureSchema(env.DB);
  const result = await env.DB.prepare("DELETE FROM designs WHERE chubby_user_id = ?1").bind(uid).run();
  return { designs: result.meta?.changes || 0 };
}

export async function handleDesigns(request: Request, env: Env, path: string): Promise<Response | null> {
  if (path === "/api/designs" && request.method === "GET") {
    const auth = await requireChubbyUser(request, env);
    if ("res" in auth) return auth.res;
    await ensureSchema(env.DB);

    const rows = await env.DB.prepare(
      `SELECT id, title, rows, cols, settings_json, thumb_image, created_at, updated_at
       FROM designs
       WHERE chubby_user_id = ?1
       ORDER BY updated_at DESC
       LIMIT ?2`
    )
      .bind(auth.user.id, MAX_DESIGNS_PER_USER)
      .all<DesignSummaryRow>();

    const designs = (rows.results || []).map((r) => ({
      id: r.id,
      title: r.title,
      rows: r.rows,
      cols: r.cols,
      settings: parseSettings(r.settings_json),
      thumbImage: r.thumb_image,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));

    return json({ designs, limit: MAX_DESIGNS_PER_USER });
  }

  if (path === "/api/designs" && request.method === "POST") {
    const auth = await requireChubbyUser(request, env);
    if ("res" in auth) return auth.res;
    await ensureSchema(env.DB);

    const parsed = await readJsonBody<SaveDesignBody>(request);
    if (!parsed.ok) return parsed.res;

    const valid = validateDesignPayload(parsed.data);
    if (!valid.ok) return errorJson(valid.error, 400);

    const countRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM designs WHERE chubby_user_id = ?1"
    )
      .bind(auth.user.id)
      .first<{ cnt: number }>();

    if ((countRow?.cnt || 0) >= MAX_DESIGNS_PER_USER) {
      return errorJson(
        `도안은 계정당 최대 ${MAX_DESIGNS_PER_USER}개까지 저장할 수 있습니다. 기존 도안을 삭제한 뒤 다시 저장해 주세요.`,
        409
      );
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO designs (
         id, chubby_user_id, title, rows, cols, settings_json,
         source_image, outline_image, thumb_image, created_at, updated_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`
    )
      .bind(
        id,
        auth.user.id,
        valid.title,
        valid.rows,
        valid.cols,
        valid.settingsJson,
        valid.sourceImage,
        valid.outlineImage,
        valid.thumbImage,
        now,
        now
      )
      .run();

    return json(
      {
        design: {
          id,
          title: valid.title,
          rows: valid.rows,
          cols: valid.cols,
          settings: parseSettings(valid.settingsJson),
          thumbImage: valid.thumbImage,
          createdAt: now,
          updatedAt: now,
        },
      },
      201
    );
  }

  const idMatch = path.match(/^\/api\/designs\/([a-zA-Z0-9-]{8,64})$/);
  if (!idMatch) return null;
  const designId = idMatch[1];

  if (request.method === "GET") {
    const auth = await requireChubbyUser(request, env);
    if ("res" in auth) return auth.res;
    await ensureSchema(env.DB);

    const row = await env.DB.prepare(
      `SELECT id, chubby_user_id, title, rows, cols, settings_json,
              source_image, outline_image, thumb_image, created_at, updated_at
       FROM designs
       WHERE id = ?1 AND chubby_user_id = ?2`
    )
      .bind(designId, auth.user.id)
      .first<DesignFullRow>();

    if (!row) return errorJson("저장된 도안을 찾을 수 없습니다.", 404);

    return json({
      design: {
        id: row.id,
        title: row.title,
        rows: row.rows,
        cols: row.cols,
        settings: parseSettings(row.settings_json),
        sourceImage: row.source_image,
        outlineImage: row.outline_image,
        thumbImage: row.thumb_image,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    });
  }

  if (request.method === "PUT") {
    const auth = await requireChubbyUser(request, env);
    if ("res" in auth) return auth.res;
    await ensureSchema(env.DB);

    const existing = await env.DB.prepare(
      "SELECT id, created_at FROM designs WHERE id = ?1 AND chubby_user_id = ?2"
    )
      .bind(designId, auth.user.id)
      .first<{ id: string; created_at: string }>();

    if (!existing) return errorJson("수정할 도안을 찾을 수 없습니다.", 404);

    const parsed = await readJsonBody<SaveDesignBody>(request);
    if (!parsed.ok) return parsed.res;

    const valid = validateDesignPayload(parsed.data);
    if (!valid.ok) return errorJson(valid.error, 400);

    const now = new Date().toISOString();

    await env.DB.prepare(
      `UPDATE designs
       SET title = ?1, rows = ?2, cols = ?3, settings_json = ?4,
           source_image = ?5, outline_image = ?6, thumb_image = ?7, updated_at = ?8
       WHERE id = ?9 AND chubby_user_id = ?10`
    )
      .bind(
        valid.title,
        valid.rows,
        valid.cols,
        valid.settingsJson,
        valid.sourceImage,
        valid.outlineImage,
        valid.thumbImage,
        now,
        designId,
        auth.user.id
      )
      .run();

    return json({
      design: {
        id: designId,
        title: valid.title,
        rows: valid.rows,
        cols: valid.cols,
        settings: parseSettings(valid.settingsJson),
        thumbImage: valid.thumbImage,
        createdAt: existing.created_at,
        updatedAt: now,
      },
    });
  }

  if (request.method === "DELETE") {
    const auth = await requireChubbyUser(request, env);
    if ("res" in auth) return auth.res;
    await ensureSchema(env.DB);

    const result = await env.DB.prepare(
      "DELETE FROM designs WHERE id = ?1 AND chubby_user_id = ?2"
    )
      .bind(designId, auth.user.id)
      .run();

    if (!result.meta?.changes) {
      return errorJson("삭제할 도안을 찾을 수 없습니다.", 404);
    }

    return json({ ok: true, id: designId });
  }

  return null;
}
