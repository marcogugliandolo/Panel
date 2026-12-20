/*
 * Sección Plazafy: estado de la web, del agente de WhatsApp, de los anuncios de Meta y de Mailchimp,
 * y la lista de pendientes. Todo se pide desde aquí (el navegador nunca ve las claves) y se guarda
 * unos minutos en memoria para no gastar peticiones de las APIs cada vez que se abre la sección.
 *
 * Solo se devuelven cifras y estados: nada de nombres, teléfonos ni correos de los contactos.
 */
import crypto from 'node:crypto';
import express from 'express';
import type {
  PlazafyAds,
  PlazafyAdsCampaign,
  PlazafyAdsMetrics,
  PlazafyAgent,
  PlazafyAgentLeads,
  PlazafyAgentPhone,
  PlazafyBlock,
  PlazafyMailchimp,
  PlazafyMailEmail,
  PlazafySummary,
  PlazafyTask,
  PlazafyUrlCheck,
  PlazafyWeb,
} from '../shared/plazafy';
import { config } from './config';
import type { DB } from './db';

const TIMEOUT_MS = 12_000;
// Con «ServerPanel-Monitor» los registros de NPM no lo cuentan como una visita.
const USER_AGENT = 'ServerPanel-Monitor/2.0 (Plazafy)';
/** Un error se vuelve a intentar antes que un dato bueno. */
const ERROR_CACHE_MS = 2 * 60_000;
/** «Actualizar» no vuelve a pedir lo que se ha pedido hace menos de esto. */
const MIN_FORCED_REFRESH_MS = 30_000;
const MAX_TASKS = 100;
const MAX_TASK_LENGTH = 200;

const DEFAULT_TASKS = [
  'Número propio para el WhatsApp de Plazafy',
  'Token permanente de Meta para el agente',
  'Plantilla «apertura_propietarios» aprobada',
  'Arreglar la condición del 2º correo de bienvenida en Mailchimp',
  'Reescribir el correo de bienvenida',
  'Medir registros en la web (píxel CompleteRegistration)',
  'Revisar anuncios nuevos (no tocar hasta ~4 ene 2027)',
  'Responder a Claudia (agente, desde el 6 nov)',
];

/** Error con un mensaje que se puede enseñar tal cual en el panel. */
class SourceError extends Error {}

const errorMessage = (error: unknown) =>
  error instanceof SourceError ? error.message : error instanceof Error ? `Error inesperado: ${error.message}` : 'Error inesperado';

function networkError(error: unknown, what: string): SourceError {
  const name = (error as Error)?.name;
  return new SourceError(name === 'TimeoutError' ? `${what} no responde (más de ${TIMEOUT_MS / 1000} s).` : `${what} no se puede alcanzar desde el servidor del panel.`);
}

const clip = (text: string, max = 300) => (text.length > max ? `${text.slice(0, max)}…` : text);
const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Guarda el último resultado de cada bloque y une las peticiones que llegan a la vez. */
function cached<T>(load: () => Promise<PlazafyBlock<T>>) {
  let value: PlazafyBlock<T> | null = null;
  let at = 0;
  let inflight: Promise<PlazafyBlock<T>> | null = null;
  return (force = false): Promise<PlazafyBlock<T>> => {
    const age = Date.now() - at;
    const ttl = value?.state === 'error' ? ERROR_CACHE_MS : config.plazafy.cacheMs;
    if (value && age < ttl && !(force && age >= MIN_FORCED_REFRESH_MS)) return Promise.resolve(value);
    if (!inflight) {
      inflight = load()
        .catch((error): PlazafyBlock<T> => {
          if (!(error instanceof SourceError)) console.error('[plazafy] Error inesperado:', error);
          return { state: 'error', error: errorMessage(error), checkedAt: Date.now() };
        })
        .then((result) => {
          value = result;
          at = Date.now();
          inflight = null;
          return result;
        });
    }
    return inflight;
  };
}

// ---------------------------------------------------------------- Web

async function checkUrl(label: string, url: string): Promise<PlazafyUrlCheck> {
  const started = performance.now();
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const latencyMs = Math.round(performance.now() - started);
    await response.body?.cancel().catch(() => undefined);
    return {
      label,
      url,
      ok: response.ok,
      status: response.status,
      latencyMs,
      finalUrl: response.redirected && response.url !== url ? response.url : null,
      error: response.ok ? null : `Responde HTTP ${response.status}`,
    };
  } catch (error) {
    const name = (error as Error)?.name;
    return {
      label,
      url,
      ok: false,
      status: null,
      latencyMs: null,
      finalUrl: null,
      error: name === 'TimeoutError' ? `No responde en ${TIMEOUT_MS / 1000} s` : 'No se puede alcanzar',
    };
  }
}

async function loadWeb(): Promise<PlazafyBlock<PlazafyWeb>> {
  const base = config.plazafy.webUrl;
  const checks = await Promise.all([checkUrl('Portada', base), checkUrl('Registro', `${base}/register`)]);
  return { state: 'ok', data: { checks }, checkedAt: Date.now() };
}

// ---------------------------------------------------------------- Agente de WhatsApp

const LEAD_STATES: Record<string, string> = {
  nuevo: 'Nuevos',
  contactado: 'Bienvenida enviada',
  conversando: 'Conversando',
  borrador_listo: 'Anuncio listo',
  publicado: 'Publicados',
  baja: 'No quieren mensajes',
};

async function agentAdmin(path: string): Promise<any> {
  const { agentUrl, agentUser, agentPassword } = config.plazafy;
  let response: Response;
  try {
    response = await fetch(`${agentUrl}${path}`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${agentUser}:${agentPassword}`).toString('base64')}`,
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw networkError(error, 'El agente');
  }
  const body = (await response.json().catch(() => null)) as any;
  if (response.status === 401) throw new SourceError('El agente no acepta el usuario o la contraseña (AGENTE_ADMIN_USER / AGENTE_ADMIN_PASSWORD).');
  if (response.status === 503) throw new SourceError('El panel del agente está desactivado: falta ADMIN_PASSWORD en el stack del agente.');
  if (!response.ok) {
    const detail = typeof body?.detail === 'string' ? body.detail : '';
    throw new SourceError(detail ? clip(detail) : `El agente ha respondido HTTP ${response.status}.`);
  }
  return body;
}

function summarizePhone(info: any): PlazafyAgentPhone {
  const verifiedName = str(info?.verified_name);
  return {
    number: str(info?.display_phone_number),
    verifiedName,
    isTestNumber: /^test number$/i.test(verifiedName ?? ''),
    status: str(info?.status),
    qualityRating: str(info?.quality_rating),
    nameStatus: str(info?.name_status),
    registered: typeof info?.registrado === 'boolean' ? info.registrado : null,
  };
}

/** Solo cuenta: no sale de aquí ningún nombre, teléfono ni mensaje. */
function summarizeLeads(list: unknown): PlazafyAgentLeads {
  const leads = Array.isArray(list) ? (list as any[]) : [];
  const counts = new Map<string, number>();
  for (const lead of leads) {
    const state = typeof lead?.estado === 'string' ? lead.estado : 'desconocido';
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  const order = Object.keys(LEAD_STATES);
  const byState = [...counts.entries()]
    .map(([state, count]) => ({ state, label: LEAD_STATES[state] ?? state, count }))
    .sort((a, b) => (order.indexOf(a.state) + 1 || 99) - (order.indexOf(b.state) + 1 || 99));
  return {
    total: leads.length,
    needYou: leads.filter((l) => num(l?.escalados_pendientes) > 0).length,
    welcomeQueued: leads.filter((l) => l?.bienvenida_pendiente === true && l?.estado !== 'baja').length,
    paused: leads.filter((l) => l?.pausado === true).length,
    byState,
  };
}

async function loadAgent(): Promise<PlazafyBlock<PlazafyAgent>> {
  const { agentUrl, agentUser, agentPassword } = config.plazafy;
  const adminMissing = [!agentUser && 'AGENTE_ADMIN_USER', !agentPassword && 'AGENTE_ADMIN_PASSWORD'].filter(Boolean) as string[];
  const healthPromise = checkUrl('Salud', `${agentUrl}/health`);
  if (adminMissing.length) {
    return { state: 'ok', data: { health: await healthPromise, admin: null, adminMissing }, checkedAt: Date.now() };
  }
  const settle = async <T>(promise: Promise<T>): Promise<{ value: T | null; error: string | null }> => {
    try {
      return { value: await promise, error: null };
    } catch (error) {
      return { value: null, error: errorMessage(error) };
    }
  };
  const [health, phone, leads, alerts] = await Promise.all([
    healthPromise,
    settle(agentAdmin('/admin/api/numero').then(summarizePhone)),
    settle(agentAdmin('/admin/api/leads').then(summarizeLeads)),
    settle(agentAdmin('/admin/api/avisos').then((r) => Boolean(r?.configurado))),
  ]);
  return {
    state: 'ok',
    data: {
      health,
      admin: {
        phone: phone.value,
        phoneError: phone.error,
        leads: leads.value,
        leadsError: leads.error,
        emailAlerts: alerts.value,
        emailAlertsError: alerts.error,
      },
      adminMissing: [],
    },
    checkedAt: Date.now(),
  };
}

// ---------------------------------------------------------------- Meta Ads

function explainMeta(error: any, status: number): string {
  const code = Number(error?.code);
  const message = typeof error?.message === 'string' ? error.message : '';
  if (code === 190) return 'Meta dice que el token no es válido o ha caducado (META_ADS_TOKEN). Usa el de un usuario del sistema, que no caduca.';
  if (code === 10 || code === 200 || (code >= 200 && code < 300) || /permission/i.test(message)) {
    return `El token no tiene permiso ads_read sobre la cuenta ${config.plazafy.metaAccount}.`;
  }
  if ([4, 17, 32, 613, 80004].includes(code)) return 'Meta pide esperar: se ha llegado al límite de peticiones. Se volverá a intentar en unos minutos.';
  if (code === 100 && /does not exist|cannot be loaded|missing permissions/i.test(message)) {
    return `La cuenta ${config.plazafy.metaAccount} no existe o el token no tiene acceso a ella.`;
  }
  if (message) return clip(`Meta: ${message}`);
  return `Meta ha respondido HTTP ${status}.`;
}

async function graph(path: string, params: Record<string, string>): Promise<any> {
  const { metaToken, metaAppSecret, metaApiVersion } = config.plazafy;
  const url = new URL(`https://graph.facebook.com/${metaApiVersion}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (metaAppSecret) url.searchParams.set('appsecret_proof', crypto.createHmac('sha256', metaAppSecret).update(metaToken).digest('hex'));
  let response: Response;
  try {
    // El token va en la cabecera, no en la dirección: así no acaba en ningún registro.
    response = await fetch(url, { headers: { Authorization: `Bearer ${metaToken}`, 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw networkError(error, 'La API de Meta');
  }
  const body = (await response.json().catch(() => null)) as any;
  if (!response.ok || body?.error) throw new SourceError(explainMeta(body?.error, response.status));
  return body;
}

type MetaAction = { action_type?: string; value?: string };

/** Primer tipo de acción que aparezca (los tipos «agrupados» ya suman los demás: no se suman entre sí). */
function actionValue(actions: MetaAction[] | undefined, types: string[]): number {
  if (!Array.isArray(actions)) return 0;
  for (const type of types) {
    const found = actions.find((a) => a.action_type === type);
    if (found) return num(found.value);
  }
  return 0;
}

const LEAD_TYPES = ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead', 'onsite_web_lead', 'leadgen_grouped'];
const REGISTRATION_TYPES = ['complete_registration', 'offsite_conversion.fb_pixel_complete_registration', 'onsite_web_complete_registration'];
const LANDING_TYPES = ['landing_page_view', 'omni_landing_page_view'];

const emptyMetrics = (): PlazafyAdsMetrics => ({ spend: 0, impressions: 0, clicks: 0, landingPageViews: 0, leads: 0, registrations: 0 });

function metricsFrom(row: any): PlazafyAdsMetrics {
  return {
    spend: num(row?.spend),
    impressions: num(row?.impressions),
    // Clics en el enlace; si Meta no los da, todos los clics.
    clicks: row?.inline_link_clicks !== undefined ? num(row.inline_link_clicks) : num(row?.clicks),
    landingPageViews: actionValue(row?.actions, LANDING_TYPES),
    leads: actionValue(row?.actions, LEAD_TYPES),
    registrations: actionValue(row?.actions, REGISTRATION_TYPES),
  };
}

function addMetrics(a: PlazafyAdsMetrics, b: PlazafyAdsMetrics): PlazafyAdsMetrics {
  return {
    spend: a.spend + b.spend,
    impressions: a.impressions + b.impressions,
    clicks: a.clicks + b.clicks,
    landingPageViews: a.landingPageViews + b.landingPageViews,
    leads: a.leads + b.leads,
    registrations: a.registrations + b.registrations,
  };
}

/** Monedas sin decimales: Meta da los presupuestos en la unidad mínima de la moneda. */
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'CLP', 'VND', 'ISK', 'PYG', 'IDR']);
const ACTIVE_STATES = new Set(['ACTIVE', 'IN_PROCESS', 'WITH_ISSUES', 'PENDING_REVIEW', 'PREAPPROVED']);

async function loadAds(): Promise<PlazafyBlock<PlazafyAds>> {
  const { metaToken, metaAccount } = config.plazafy;
  if (!metaToken) return { state: 'unconfigured', missing: ['META_ADS_TOKEN'] };

  const insightFields = 'campaign_id,campaign_name,spend,impressions,clicks,inline_link_clicks,actions';
  const [account, campaigns, week, today, adsets] = await Promise.all([
    graph(metaAccount, { fields: 'name,currency' }),
    graph(`${metaAccount}/campaigns`, { fields: 'id,name,status,effective_status,daily_budget,lifetime_budget', limit: '200' }),
    graph(`${metaAccount}/insights`, { level: 'campaign', date_preset: 'last_7d', fields: insightFields, limit: '200' }),
    graph(`${metaAccount}/insights`, { level: 'campaign', date_preset: 'today', fields: insightFields, limit: '200' }),
    // Los presupuestos pueden estar en los conjuntos de anuncios: si falla, se sigue sin ellos.
    graph(`${metaAccount}/adsets`, { fields: 'campaign_id,daily_budget,effective_status', limit: '500' }).catch((error: unknown) => ({ error })),
  ]);

  const currency = str(account?.currency) ?? 'EUR';
  const divisor = ZERO_DECIMAL.has(currency) ? 1 : 100;
  const warnings: string[] = [];
  const adsetBudgets = new Map<string, number>();
  if ('error' in adsets) {
    warnings.push(`No se han podido leer los conjuntos de anuncios: ${errorMessage(adsets.error)}`);
  } else {
    for (const set of (adsets?.data ?? []) as any[]) {
      if (!ACTIVE_STATES.has(set?.effective_status) || !numOrNull(set?.daily_budget)) continue;
      adsetBudgets.set(set.campaign_id, (adsetBudgets.get(set.campaign_id) ?? 0) + num(set.daily_budget));
    }
  }

  const weekById = new Map<string, any>(((week?.data ?? []) as any[]).map((r) => [String(r.campaign_id), r]));
  const todayById = new Map<string, any>(((today?.data ?? []) as any[]).map((r) => [String(r.campaign_id), r]));

  const list: PlazafyAdsCampaign[] = ((campaigns?.data ?? []) as any[]).map((c) => {
    const id = String(c.id);
    const campaignBudget = numOrNull(c.daily_budget);
    const fromAdsets = adsetBudgets.get(id);
    return {
      id,
      name: str(c.name) ?? id,
      status: str(c.status) ?? '',
      effectiveStatus: str(c.effective_status) ?? str(c.status) ?? '',
      dailyBudget: campaignBudget ? campaignBudget / divisor : fromAdsets ? fromAdsets / divisor : null,
      budgetSource: campaignBudget ? 'campaign' : fromAdsets ? 'adsets' : null,
      last7d: weekById.has(id) ? metricsFrom(weekById.get(id)) : emptyMetrics(),
      today: todayById.has(id) ? metricsFrom(todayById.get(id)) : emptyMetrics(),
    };
  });

  // Campañas con gasto que ya no salen en la lista (archivadas): se añaden para que cuadren los totales.
  const known = new Set(list.map((c) => c.id));
  for (const [id, row] of weekById) {
    if (known.has(id)) continue;
    list.push({
      id,
      name: str(row.campaign_name) ?? id,
      status: 'ARCHIVED',
      effectiveStatus: 'ARCHIVED',
      dailyBudget: null,
      budgetSource: null,
      last7d: metricsFrom(row),
      today: todayById.has(id) ? metricsFrom(todayById.get(id)) : emptyMetrics(),
    });
  }

  // Primero las activas y, dentro de cada grupo, las que más han gastado.
  list.sort(
    (a, b) =>
      Number(ACTIVE_STATES.has(b.effectiveStatus)) - Number(ACTIVE_STATES.has(a.effectiveStatus)) ||
      b.last7d.spend - a.last7d.spend ||
      a.name.localeCompare(b.name, 'es'),
  );

  const totals = {
    last7d: list.reduce((acc, c) => addMetrics(acc, c.last7d), emptyMetrics()),
    today: list.reduce((acc, c) => addMetrics(acc, c.today), emptyMetrics()),
  };

  return {
    state: 'ok',
    data: { account: metaAccount, accountName: str(account?.name), currency, campaigns: list, totals },
    checkedAt: Date.now(),
    ...(warnings.length ? { warnings } : {}),
  };
}

// ---------------------------------------------------------------- Mailchimp

async function mailchimp(path: string, params: Record<string, string> = {}): Promise<any> {
  const { mailchimpKey, mailchimpServer } = config.plazafy;
  const url = new URL(`https://${mailchimpServer}.api.mailchimp.com/3.0${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Basic ${Buffer.from(`panel:${mailchimpKey}`).toString('base64')}`,
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw networkError(error, 'Mailchimp');
  }
  const body = (await response.json().catch(() => null)) as any;
  if (response.status === 401 || response.status === 403) {
    throw new SourceError('Mailchimp no acepta la clave (MAILCHIMP_API_KEY) o no es de ese servidor (MAILCHIMP_SERVER).');
  }
  if (!response.ok) {
    const detail = typeof body?.detail === 'string' ? body.detail : '';
    throw new SourceError(clip(detail ? `Mailchimp: ${detail}` : `Mailchimp ha respondido HTTP ${response.status}.`));
  }
  return body;
}

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const LIST_FIELDS = 'id,name,stats.member_count,stats.unsubscribe_count,stats.cleaned_count,stats.total_contacts,stats.open_rate,stats.click_rate';

async function findList(): Promise<any> {
  const { mailchimpListId, mailchimpListName } = config.plazafy;
  if (mailchimpListId) return mailchimp(`/lists/${encodeURIComponent(mailchimpListId)}`, { fields: LIST_FIELDS });
  const all = await mailchimp('/lists', { count: '100', fields: LIST_FIELDS.split(',').map((f) => `lists.${f}`).join(',') });
  const lists = (all?.lists ?? []) as any[];
  const wanted = normalize(mailchimpListName);
  const found = lists.find((l) => normalize(String(l?.name ?? '')) === wanted) ?? lists.find((l) => normalize(String(l?.name ?? '')).includes(wanted));
  if (!found) {
    throw new SourceError(
      `No hay ninguna lista llamada «${mailchimpListName}» en Mailchimp${lists.length ? ` (hay ${lists.length})` : ''}. Pon su id en MAILCHIMP_LIST_ID.`,
    );
  }
  return found;
}

/** Altas y bajas de los últimos 7 días, de la actividad diaria de la lista (sin datos de ningún contacto). */
async function listActivity(listId: string): Promise<{ added: number; unsubscribed: number }> {
  const result = await mailchimp(`/lists/${encodeURIComponent(listId)}/activity`, {
    count: '8',
    fields: 'activity.day,activity.subs,activity.unsubs,activity.other_adds',
  });
  const since = new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10);
  let added = 0;
  let unsubscribed = 0;
  for (const day of (result?.activity ?? []) as any[]) {
    if (typeof day?.day !== 'string' || day.day < since) continue;
    added += num(day.subs) + num(day.other_adds);
    unsubscribed += num(day.unsubs);
  }
  return { added, unsubscribed };
}

/** Las tasas de los informes van de 0 a 1; las de la lista ya vienen en porcentaje. */
const fraction = (value: unknown) => {
  const n = numOrNull(value);
  return n === null ? null : n * 100;
};

async function automationStats(listId: string): Promise<{ automations: PlazafyMailchimp['automations']; note: string | null }> {
  const automations: PlazafyMailchimp['automations'] = [];
  const notes: string[] = [];

  // Automatizaciones clásicas de la lista, con las cifras de cada correo.
  try {
    const result = await mailchimp('/automations', {
      count: '100',
      fields: 'automations.id,automations.status,automations.settings.title,automations.recipients.list_id,automations.emails_sent',
    });
    const mine = ((result?.automations ?? []) as any[]).filter((a) => a?.recipients?.list_id === listId).slice(0, 6);
    for (const automation of mine) {
      const emailsResult = await mailchimp(`/automations/${encodeURIComponent(automation.id)}/emails`, {
        fields: 'emails.id,emails.position,emails.status,emails.emails_sent,emails.settings.title,emails.settings.subject_line,emails.report_summary',
      }).catch(() => null);
      const emails: PlazafyMailEmail[] = ((emailsResult?.emails ?? []) as any[]).map((e) => ({
        id: String(e.id),
        title: str(e?.settings?.title) ?? str(e?.settings?.subject_line) ?? `Correo ${num(e.position)}`,
        subject: str(e?.settings?.subject_line),
        status: str(e?.status),
        position: numOrNull(e?.position),
        sent: num(e?.emails_sent),
        uniqueOpens: numOrNull(e?.report_summary?.unique_opens),
        openRate: fraction(e?.report_summary?.open_rate),
        uniqueClicks: numOrNull(e?.report_summary?.subscriber_clicks),
        clickRate: fraction(e?.report_summary?.click_rate),
      }));
      emails.sort((a, b) => (a.position ?? 99) - (b.position ?? 99));
      automations.push({
        id: String(automation.id),
        title: str(automation?.settings?.title) ?? 'Automatización',
        status: str(automation?.status) ?? '',
        sent: num(automation?.emails_sent),
        emails,
      });
    }
  } catch (error) {
    notes.push(`Automatizaciones clásicas: ${errorMessage(error)}`);
  }

  // Correos automáticos que salen en los informes (algunos recorridos aparecen aquí).
  try {
    const result = await mailchimp('/reports', {
      count: '100',
      fields:
        'reports.id,reports.campaign_title,reports.subject_line,reports.type,reports.list_id,reports.emails_sent,' +
        'reports.opens.unique_opens,reports.opens.open_rate,reports.clicks.unique_subscriber_clicks,reports.clicks.click_rate',
    });
    const seen = new Set(automations.flatMap((a) => a.emails.map((e) => e.id)));
    const emails: PlazafyMailEmail[] = ((result?.reports ?? []) as any[])
      .filter((r) => r?.list_id === listId && /^(automation|auto)$/.test(String(r?.type)) && !seen.has(String(r.id)))
      .map((r) => ({
        id: String(r.id),
        title: str(r.campaign_title) ?? str(r.subject_line) ?? 'Correo',
        subject: str(r.subject_line),
        status: null,
        position: null,
        sent: num(r.emails_sent),
        uniqueOpens: numOrNull(r?.opens?.unique_opens),
        openRate: fraction(r?.opens?.open_rate),
        uniqueClicks: numOrNull(r?.clicks?.unique_subscriber_clicks),
        clickRate: fraction(r?.clicks?.click_rate),
      }));
    if (emails.length) {
      automations.push({ id: 'informes', title: 'Correos automáticos (informes)', status: '', sent: emails.reduce((s, e) => s + e.sent, 0), emails });
    }
  } catch (error) {
    notes.push(`Informes: ${errorMessage(error)}`);
  }

  const hasEmails = automations.some((a) => a.emails.length > 0);
  if (!hasEmails) {
    notes.unshift('Mailchimp no da por su API las cifras de los Customer Journeys: los envíos, aperturas y clics de cada correo se ven en Mailchimp › Automatizaciones.');
  }
  return { automations, note: notes.length ? notes.join(' ') : null };
}

async function loadMailchimp(): Promise<PlazafyBlock<PlazafyMailchimp>> {
  const { mailchimpKey, mailchimpServer } = config.plazafy;
  const missing = [!mailchimpKey && 'MAILCHIMP_API_KEY', !mailchimpServer && 'MAILCHIMP_SERVER'].filter(Boolean) as string[];
  if (missing.length) return { state: 'unconfigured', missing };
  if (!/^[a-z]{2,4}\d{1,3}$/.test(mailchimpServer)) throw new SourceError('MAILCHIMP_SERVER no parece válido: tiene que ser algo como «us15».');

  const list = await findList();
  const listId = String(list.id);
  const warnings: string[] = [];
  const [activity, auto] = await Promise.all([
    listActivity(listId).catch((error: unknown) => {
      warnings.push(`No se han podido leer las altas de la semana: ${errorMessage(error)}`);
      return null;
    }),
    automationStats(listId),
  ]);

  const stats = list.stats ?? {};
  const subscribed = num(stats.member_count);
  const unsubscribed = num(stats.unsubscribe_count);
  const cleaned = num(stats.cleaned_count);
  return {
    state: 'ok',
    data: {
      listId,
      listName: str(list.name) ?? listId,
      contacts: numOrNull(stats.total_contacts) ?? subscribed + unsubscribed + cleaned,
      subscribed,
      unsubscribed,
      cleaned,
      added7d: activity?.added ?? null,
      unsubscribed7d: activity?.unsubscribed ?? null,
      openRate: numOrNull(stats.open_rate),
      clickRate: numOrNull(stats.click_rate),
      automations: auto.automations,
      automationNote: auto.note,
    },
    checkedAt: Date.now(),
    ...(warnings.length ? { warnings } : {}),
  };
}

// ---------------------------------------------------------------- Pendientes

function createTaskStore(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plazafy_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      done_at INTEGER
    );
  `);
  // La lista inicial se carga una sola vez: lo que borres no vuelve a aparecer.
  const seeded = db.prepare("SELECT value FROM settings WHERE key = 'plazafy_tasks_seeded'").get();
  if (!seeded) {
    const insert = db.prepare('INSERT INTO plazafy_tasks (text, done, created_at) VALUES (?, 0, ?)');
    db.transaction(() => {
      const now = Date.now();
      DEFAULT_TASKS.forEach((text, i) => insert.run(text, now + i));
      db.prepare("INSERT INTO settings (key, value) VALUES ('plazafy_tasks_seeded', '1') ON CONFLICT(key) DO NOTHING").run();
    })();
  }

  const list = (): PlazafyTask[] =>
    (db.prepare('SELECT id, text, done, created_at, done_at FROM plazafy_tasks ORDER BY id').all() as any[]).map((r) => ({
      id: r.id,
      text: r.text,
      done: r.done === 1,
      createdAt: r.created_at,
      doneAt: r.done_at ?? null,
    }));

  return {
    list,
    add(text: string) {
      const count = (db.prepare('SELECT COUNT(*) AS n FROM plazafy_tasks').get() as { n: number }).n;
      if (count >= MAX_TASKS) throw new SourceError(`Como mucho ${MAX_TASKS} pendientes.`);
      db.prepare('INSERT INTO plazafy_tasks (text, done, created_at) VALUES (?, 0, ?)').run(text, Date.now());
    },
    update(id: number, changes: { done?: boolean; text?: string }) {
      const row = db.prepare('SELECT id FROM plazafy_tasks WHERE id = ?').get(id);
      if (!row) return false;
      if (changes.done !== undefined) {
        db.prepare('UPDATE plazafy_tasks SET done = ?, done_at = ? WHERE id = ?').run(changes.done ? 1 : 0, changes.done ? Date.now() : null, id);
      }
      if (changes.text !== undefined) db.prepare('UPDATE plazafy_tasks SET text = ? WHERE id = ?').run(changes.text, id);
      return true;
    },
    remove(id: number) {
      return db.prepare('DELETE FROM plazafy_tasks WHERE id = ?').run(id).changes > 0;
    },
  };
}

// ---------------------------------------------------------------- Rutas

export function createPlazafyService(db: DB) {
  const tasks = createTaskStore(db);
  const web = cached(loadWeb);
  const agent = cached(loadAgent);
  const ads = cached(loadAds);
  const mail = cached(loadMailchimp);

  async function summary(force: boolean): Promise<PlazafySummary> {
    const [w, a, m, mc] = await Promise.all([web(force), agent(force), ads(force), mail(force)]);
    return { web: w, agent: a, ads: m, mailchimp: mc, tasks: tasks.list(), cacheMinutes: Math.round(config.plazafy.cacheMs / 60_000) };
  }

  const readText = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_TASK_LENGTH) : '');
  const readId = (value: string) => {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
  };

  const router = express.Router();

  router.get('/', async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await summary(req.query.refresh === '1'));
    } catch (error) {
      next(error);
    }
  });

  router.get('/tasks', (_req, res) => {
    res.json(tasks.list());
  });

  router.post('/tasks', (req, res) => {
    const text = readText(req.body?.text);
    if (!text) {
      res.status(400).json({ error: 'Escribe el pendiente' });
      return;
    }
    try {
      tasks.add(text);
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
      return;
    }
    res.json(tasks.list());
  });

  router.put('/tasks/:id', (req, res) => {
    const id = readId(req.params.id);
    const changes: { done?: boolean; text?: string } = {};
    if (typeof req.body?.done === 'boolean') changes.done = req.body.done;
    if (req.body?.text !== undefined) {
      const text = readText(req.body.text);
      if (!text) {
        res.status(400).json({ error: 'El pendiente no puede quedar vacío' });
        return;
      }
      changes.text = text;
    }
    if (!id || !tasks.update(id, changes)) {
      res.status(404).json({ error: 'Ese pendiente ya no existe' });
      return;
    }
    res.json(tasks.list());
  });

  router.delete('/tasks/:id', (req, res) => {
    const id = readId(req.params.id);
    if (!id || !tasks.remove(id)) {
      res.status(404).json({ error: 'Ese pendiente ya no existe' });
      return;
    }
    res.json(tasks.list());
  });

  return { router };
}
