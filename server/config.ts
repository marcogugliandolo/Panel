import path from 'node:path';

function positiveNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** «1582138353919717» o «act_1582138353919717» → «act_1582138353919717». */
function normalizeAdAccount(value: string): string {
  const id = value.trim().replace(/^act_/, '');
  return /^\d+$/.test(id) ? `act_${id}` : 'act_1582138353919717';
}

/** «a, B ,c» → ['a', 'b', 'c'] (en minúsculas y sin vacíos). */
function listOf(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export const config = {
  port: positiveNumber('PORT', 3000),
  isProduction: process.env.NODE_ENV === 'production',
  dataDir: process.env.DATA_DIR || path.join(process.cwd(), 'data'),

  // Acceso al panel. Sin PANEL_PASSWORD se genera una contraseña temporal en cada arranque.
  username: process.env.PANEL_USERNAME || 'admin',
  password: process.env.PANEL_PASSWORD || '',
  sessionDays: positiveNumber('SESSION_DAYS', 30),
  // Avisos por Telegram. Lo normal es configurarlos desde el panel; estas variables, si están, mandan.
  telegramToken: (process.env.TELEGRAM_BOT_TOKEN || '').trim(),
  telegramChatId: (process.env.TELEGRAM_CHAT_ID || '').trim(),
  telegramApiUrl: (process.env.TELEGRAM_API_URL || 'https://api.telegram.org').replace(/\/+$/, ''),
  notifyIntervalMs: positiveNumber('NOTIFY_INTERVAL_SECONDS', 10) * 1000,
  // Desactiva el doble factor al arrancar (si pierdes el móvil y los códigos de recuperación). Quítala después.
  twoFactorReset: /^(1|true|si|sí|yes)$/i.test(process.env.PANEL_2FA_RESET || ''),

  // Token que deben enviar los scripts de métricas. Vacío = se aceptan envíos sin token.
  statsToken: process.env.STATS_TOKEN || '',

  // Un servidor se considera caído si lleva este tiempo sin enviar métricas.
  // Los scripts se ejecutan cada minuto por cron: 5 minutos sin datos = 5 envíos perdidos.
  offlineAfterMs: positiveNumber('OFFLINE_AFTER_MINUTES', 2) * 60_000,
  // Días de historial (métricas y comprobaciones de webs) que se conservan.
  historyDays: positiveNumber('HISTORY_DAYS', 30),

  portainerUrl: (process.env.PORTAINER_URL || '').replace(/\/+$/, ''),
  portainerToken: process.env.PORTAINER_TOKEN || '',

  // Proxies de confianza para X-Forwarded-For / X-Forwarded-Proto (Nginx Proxy Manager, Traefik…).
  trustProxy: process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal',

  // Sección Plazafy: los clientes de plazafy.es (GET /api/panel/resumen con la cabecera X-Panel-Key).
  plazafy: {
    cacheMs: positiveNumber('PLAZAFY_CACHE_MINUTES', 10) * 60_000,
    url: (process.env.PLAZAFY_URL || 'https://plazafy.es').trim().replace(/\/+$/, ''),
    panelKey: (process.env.PLAZAFY_PANEL_KEY || '').trim(),
    // Cuentas propias y de prueba que no se cuentan como clientes (además de las que ya quita Plazafy).
    // Correos exactos, separados por comas.
    excludeEmails: listOf(process.env.PLAZAFY_EXCLUDE_EMAILS || ''),
    // Dominios cuyas cuentas son internas (las de Plazafy y la tuya).
    excludeDomains: listOf(process.env.PLAZAFY_EXCLUDE_DOMAINS ?? 'plazafy.app,plazafy.es,marcogugliandolo.com'),
    // Mailchimp, opcional: solo para saber qué clientes llegaron por el formulario de los anuncios de Meta.
    mailchimpKey: (process.env.MAILCHIMP_API_KEY || '').trim(),
    // Si no se pone, se saca del final de la clave (…-us15).
    mailchimpServer: (process.env.MAILCHIMP_SERVER || (process.env.MAILCHIMP_API_KEY || '').trim().split('-')[1] || '').trim().toLowerCase(),
    mailchimpListId: (process.env.MAILCHIMP_LIST_ID || '').trim(),
    mailchimpListName: (process.env.MAILCHIMP_LIST_NAME || 'Alojamiento plazas de garaje').trim(),
    // Etiqueta de los contactos que llegan por el formulario de los anuncios de Meta.
    mailchimpOwnersTag: (process.env.MAILCHIMP_OWNERS_TAG || 'Propietarios').trim(),
    // Anuncios de Meta, opcional: token de solo lectura (permiso ads_read) de un usuario del sistema.
    metaToken: (process.env.META_ADS_TOKEN || '').trim(),
    metaAccount: normalizeAdAccount(process.env.META_ADS_ACCOUNT || 'act_1582138353919717'),
    // Opcional: si la app de Meta pide «appsecret_proof».
    metaAppSecret: (process.env.META_APP_SECRET || '').trim(),
    metaApiVersion: (process.env.META_API_VERSION || 'v23.0').trim(),
  },
};
