/*
 * Sección Plazafy: lo que el servidor del panel consulta (con caché) y devuelve a la interfaz.
 * Solo cifras y estados: nunca claves ni datos personales de los contactos.
 */

/** Estado de cada bloque: sin variables, con error o con datos. */
export type PlazafyBlock<T> =
  | { state: 'unconfigured'; missing: string[] }
  | { state: 'error'; error: string; checkedAt: number }
  | { state: 'ok'; data: T; checkedAt: number; warnings?: string[] };

export interface PlazafyUrlCheck {
  label: string;
  url: string;
  ok: boolean;
  status: number | null;
  latencyMs: number | null;
  /** Dirección final si hubo redirecciones. */
  finalUrl: string | null;
  error: string | null;
}

export interface PlazafyWeb {
  checks: PlazafyUrlCheck[];
}

export interface PlazafyAgentPhone {
  number: string | null;
  verifiedName: string | null;
  /** «Test Number»: el número de prueba que da Meta. */
  isTestNumber: boolean;
  status: string | null;
  qualityRating: string | null;
  nameStatus: string | null;
  registered: boolean | null;
}

export interface PlazafyAgentLeads {
  total: number;
  needYou: number;
  welcomeQueued: number;
  paused: number;
  /** Conversaciones por estado (nuevo, contactado, conversando, borrador_listo, publicado, baja…). */
  byState: { state: string; label: string; count: number }[];
}

export interface PlazafyAgent {
  health: PlazafyUrlCheck;
  /** null si no hay usuario y contraseña del panel del agente. */
  admin:
    | null
    | {
        phone: PlazafyAgentPhone | null;
        phoneError: string | null;
        leads: PlazafyAgentLeads | null;
        leadsError: string | null;
        emailAlerts: boolean | null;
        emailAlertsError: string | null;
      };
  /** Variables que faltan para la parte de administración. */
  adminMissing: string[];
}

export interface PlazafyAdsCampaign {
  id: string;
  name: string;
  status: string;
  effectiveStatus: string;
  dailyBudget: number | null;
  /** De dónde sale el presupuesto diario: de la campaña o sumando sus conjuntos de anuncios activos. */
  budgetSource: 'campaign' | 'adsets' | null;
  last7d: PlazafyAdsMetrics;
  today: PlazafyAdsMetrics;
}

export interface PlazafyAdsMetrics {
  spend: number;
  impressions: number;
  clicks: number;
  landingPageViews: number;
  leads: number;
  registrations: number;
}

export interface PlazafyAds {
  account: string;
  accountName: string | null;
  currency: string;
  campaigns: PlazafyAdsCampaign[];
  totals: { last7d: PlazafyAdsMetrics; today: PlazafyAdsMetrics };
}

export interface PlazafyMailEmail {
  id: string;
  title: string;
  subject: string | null;
  status: string | null;
  position: number | null;
  sent: number;
  uniqueOpens: number | null;
  openRate: number | null;
  uniqueClicks: number | null;
  clickRate: number | null;
}

export interface PlazafyMailchimp {
  listId: string;
  listName: string;
  contacts: number;
  subscribed: number;
  unsubscribed: number;
  cleaned: number;
  /** Altas de los últimos 7 días (formularios + API). null si Mailchimp no lo ha dado. */
  added7d: number | null;
  unsubscribed7d: number | null;
  openRate: number | null;
  clickRate: number | null;
  automations: { id: string; title: string; status: string; sent: number; emails: PlazafyMailEmail[] }[];
  /** Por qué no hay estadísticas de los correos de la automatización, si no las hay. */
  automationNote: string | null;
}

export interface PlazafyTask {
  id: number;
  text: string;
  done: boolean;
  createdAt: number;
  doneAt: number | null;
}

export interface PlazafySummary {
  web: PlazafyBlock<PlazafyWeb>;
  agent: PlazafyBlock<PlazafyAgent>;
  ads: PlazafyBlock<PlazafyAds>;
  mailchimp: PlazafyBlock<PlazafyMailchimp>;
  tasks: PlazafyTask[];
  /** Minutos que se guardan los datos antes de volver a pedirlos. */
  cacheMinutes: number;
}
