import path from 'node:path';

function positiveNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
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

  // Sección Plazafy. Todo opcional: cada bloque sin sus variables sale como «Sin configurar».
  plazafy: {
    cacheMs: positiveNumber('PLAZAFY_CACHE_MINUTES', 10) * 60_000,
    webUrl: (process.env.PLAZAFY_WEB_URL || 'https://plazafy.es').trim().replace(/\/+$/, ''),
    agentUrl: (process.env.AGENTE_URL || 'https://agente.plazafy.es').trim().replace(/\/+$/, ''),
    agentUser: (process.env.AGENTE_ADMIN_USER || '').trim(),
    agentPassword: process.env.AGENTE_ADMIN_PASSWORD || '',
    metaToken: (process.env.META_ADS_TOKEN || '').trim(),
    metaAccount: normalizeAdAccount(process.env.META_ADS_ACCOUNT || 'act_1582138353919717'),
    metaAppSecret: (process.env.META_APP_SECRET || '').trim(),
    metaApiVersion: (process.env.META_API_VERSION || 'v23.0').trim(),
    mailchimpKey: (process.env.MAILCHIMP_API_KEY || '').trim(),
    // Si no se pone, se saca del final de la clave (…-us15).
    mailchimpServer: (process.env.MAILCHIMP_SERVER || (process.env.MAILCHIMP_API_KEY || '').trim().split('-')[1] || '').trim().toLowerCase(),
    mailchimpListId: (process.env.MAILCHIMP_LIST_ID || '').trim(),
    mailchimpListName: (process.env.MAILCHIMP_LIST_NAME || 'Alojamiento plazas de garaje').trim(),
  },
};

function normalizeAdAccount(value: string): string {
  const id = value.trim().replace(/^act_/, '');
  return /^\d+$/.test(id) ? `act_${id}` : 'act_1582138353919717';
}
