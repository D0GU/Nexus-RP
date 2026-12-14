// Paths and constants. Overridable by environment for tests.
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const home = os.homedir();
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.NEXUS_DATA || path.join(home, '.local/share/nexus');
export const CONFIG_DIR = process.env.NEXUS_CONFIG || path.join(home, '.config/nexus');
export const CACHE_DIR = process.env.NEXUS_CACHE || path.join(DATA_DIR, 'cache');
export const MEDIA_DIR = process.env.NEXUS_MEDIA || path.join(DATA_DIR, 'media');
export const PORT = Number(process.env.NEXUS_PORT || 38308);
export const HOST = process.env.NEXUS_HOST || '127.0.0.1';
export const WEB_DIST = process.env.NEXUS_WEB_DIST ? path.resolve(ROOT, process.env.NEXUS_WEB_DIST) : path.join(ROOT, 'web/dist');
// tests can point the OpenRouter client at a local stand-in
export const OPENROUTER_API = process.env.NEXUS_OPENROUTER_API || 'https://openrouter.ai/api/v1';
export const BACKUP_DIR = process.env.NEXUS_BACKUPS || '/mnt/data/nexus-backups';
export const COMFY_URL = process.env.NEXUS_COMFY || 'http://192.168.1.142:8188';
export const TZ = process.env.TZ || 'America/Belize';
export const SECURE_COOKIES = process.env.NEXUS_INSECURE_COOKIES ? false : true;
export const DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash';
