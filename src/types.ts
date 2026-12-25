import type { D1Database, Fetcher } from "@cloudflare/workers-types";

export type { D1Database };

export interface ChubbyUser {
  id: string;
  name: string;
  email: string;
}

export interface ChubbyLinks {
  login: string;
  google: string;
  account: string;
  logout: string;
  plans?: string;
  hub?: string;
}

export interface ChubbySessionPayload {
  user: ChubbyUser | null;
  access?: Record<string, { level?: string; expiresAt?: string | null }>;
  products?: Record<string, { name: string; url: string; free?: boolean; hidden?: boolean }>;
  links: ChubbyLinks;
}

export interface ChubbyAuthService {
  session(cookieHeader: string, country?: string, lang?: string): Promise<ChubbySessionPayload>;
  logout(cookieHeader: string): Promise<{ ok: boolean }>;
}

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  CHUBBY_AUTH?: ChubbyAuthService;
  CHUBBY_AUTH_ORIGIN?: string;
}

export interface DesignSummaryRow {
  id: string;
  title: string;
  rows: number;
  cols: number;
  settings_json: string;
  thumb_image: string;
  created_at: string;
  updated_at: string;
}

export interface DesignFullRow extends DesignSummaryRow {
  chubby_user_id: string;
  source_image: string;
  outline_image: string;
}
