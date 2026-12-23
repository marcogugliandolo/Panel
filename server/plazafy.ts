/*
 * Sección Plazafy: los clientes de plazafy.es (cifras de la plataforma, embudo de trazabilidad y últimos registrados)
 * y, si hay META_ADS_TOKEN, los anuncios de Meta publicados con su imagen.
 *
 * Los datos salen de un único endpoint de solo lectura de Plazafy, GET /api/panel/resumen, protegido con la cabecera
 * X-Panel-Key (PLAZAFY_PANEL_KEY). Plazafy ya quita las cuentas internas (admin y «Plazafy Demo"); el panel quita
 * además las propias y de prueba (PLAZAFY_EXCLUDE_EMAILS, PLAZAFY_EXCLUDE_DOMAINS y los correos con «+prueba»).
 *
 * Mailchimp es opcional: si está configurado, se cruzan los correos con los de la etiqueta de los propietarios
 * (los que dejaron sus datos en el formulario de los anuncios de Meta) para saber quién vino de ahí.
 *
 * Todo se pide desde aquí (el navegador nunca ve las claves) y se queda en memoria unos minutos: no se escribe en
 * registros ni en la base de datos del panel, y a la interfaz solo va lo que se pinta (los últimos 20, nunca teléfonos).
 */
import express from 'express';
import crypto from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import type {
  PlazafyAd,
  PlazafyAdState,
  PlazafyAds,
  PlazafyAdsMetrics,
  PlazafyBlock,
  PlazafyClientUser,
  PlazafyClients,
  PlazafyFunnelStep,
  PlazafySummary,
} from '../shared/plazafy';
import type { Diagnosis, Monitor, RouteStep, RouteStepId } from '../shared/types';
import { config } from './config';

const TIMEOUT_MS = 15_000;
const USER_AGENT = 'ServerPanel-Monitor/2.0 (Plazafy)';
/** Un error se vuelve a intentar antes que un dato bueno. */
const ERROR_CACHE_MS = 2 * 60_000;
/** «Actualizar» no vuelve a pedir lo que se ha pedido hace menos de esto. */
const MIN_FORCED_REFRESH_MS = 30_000;
const RECENT_CLIENTS = 20;

/** Error con un mensaje que se puede enseñar tal cual en el panel. */
class SourceError extends Error {}
/** Falta algo por configurar (en Plazafy o en el stack): no es una avería. */
class SetupError extends SourceError {}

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
const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const parseTime = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
  if (typeof value !== 'string' || !value.trim()) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
};

const emailOf = (value: unknown) => {
  const email = str(value)?.toLowerCase() ?? null;
  return email && email.includes('@') ? email : null;
};

/** Guarda el último resultado y une las peticiones que llegan a la vez. */
function cached<T>(load: () => Promise<PlazafyBlock<T>>) {
  let value: PlazafyBlock<T> | null = null;
  let at = 0;
  let inflight: Promise<PlazafyBlock<T>> | null = null;
  return (force = false): Promise<PlazafyBlock<T>> => {
    const age = Date.now() - at;
    const ttl = value?.state === 'error' || value?.state === 'setup' ? ERROR_CACHE_MS : config.plazafy.cacheMs;
    if (value && age < ttl && !(force && age >= MIN_FORCED_REFRESH_MS)) return Promise.resolve(value);
    if (!inflight) {
      inflight = load()
        .catch((error): PlazafyBlock<T> => {
          if (error instanceof SetupError) return { state: 'setup', message: error.message, checkedAt: Date.now() };
          // Solo el mensaje del error: nunca datos de los clientes.
          if (!(error instanceof SourceError)) console.error('[plazafy] Error inesperado:', error instanceof Error ? error.message : 'desconocido');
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

// ---------------------------------------------------------------- Resumen de plazafy.es

async function fetchSummary(): Promise<any> {
  const { url, panelKey } = config.plazafy;
  let response: Response;
  try {
    response = await fetch(`${url}/api/panel/resumen`, {
      method: 'GET',
      headers: { 'X-Panel-Key': panelKey, Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw networkError(error, 'plazafy.es');
  }
  if (response.status === 503) throw new SetupError('Plazafy aún no tiene activado el resumen para el panel.');
  if (response.status === 401 || response.status === 403) throw new SetupError('La clave PLAZAFY_PANEL_KEY no coincide con la de Plazafy.');
  if (response.status === 404) throw new SetupError('Plazafy todavía no tiene /api/panel/resumen (pendiente en Emergent).');
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new SourceError(`plazafy.es ha respondido HTTP ${response.status} al pedir el resumen.`);
  }
  const body = (await response.json().catch(() => null)) as any;
  // Si la ruta no existe, algunas webs devuelven su página (HTML) con un 200 en vez de un 404.
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new SetupError('Plazafy todavía no tiene /api/panel/resumen (pendiente en Emergent).');
  }
  return body;
}

const ORIGINS: Record<string, string> = {
  web: 'web',
  app: 'app',
  mobile: 'app',
  movil: 'app',
  whatsapp: 'WhatsApp',
  agente: 'WhatsApp',
  google: 'Google',
  apple: 'Apple',
};

const originOf = (value: unknown): string | null => {
  const raw = str(value);
  return raw ? (ORIGINS[normalize(raw)] ?? clip(raw, 24)) : null;
};

// ---------------------------------------------------------------- Mailchimp (opcional, solo para el cruce)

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

async function findListId(): Promise<string> {
  const { mailchimpListId, mailchimpListName } = config.plazafy;
  if (mailchimpListId) return mailchimpListId;
  const all = await mailchimp('/lists', { count: '100', fields: 'lists.id,lists.name' });
  const lists = (all?.lists ?? []) as any[];
  const wanted = normalize(mailchimpListName);
  const found = lists.find((l) => normalize(String(l?.name ?? '')) === wanted) ?? lists.find((l) => normalize(String(l?.name ?? '')).includes(wanted));
  if (!found) throw new SourceError(`No hay ninguna lista llamada «${mailchimpListName}» en Mailchimp. Pon su id en MAILCHIMP_LIST_ID.`);
  return String(found.id);
}

/** Correos con la etiqueta de los propietarios (formulario de Meta) y la fecha en que llegaron. Solo en memoria. */
async function metaContacts(): Promise<Map<string, number | null>> {
  const tag = config.plazafy.mailchimpOwnersTag;
  const listId = encodeURIComponent(await findListId());
  // Las etiquetas son segmentos «estáticos»: se descarga solo esa etiqueta, no toda la lista.
  const segments = await mailchimp(`/lists/${listId}/segments`, { type: 'static', count: '1000', fields: 'segments.id,segments.name' });
  const wanted = normalize(tag);
  const segment = ((segments?.segments ?? []) as any[]).find((s) => normalize(String(s?.name ?? '')) === wanted);
  if (!segment) throw new SourceError(`No hay ninguna etiqueta «${tag}» en la lista de Mailchimp.`);

  const contacts = new Map<string, number | null>();
  for (let offset = 0; offset < 10_000; offset += 1000) {
    const page = await mailchimp(`/lists/${listId}/segments/${encodeURIComponent(String(segment.id))}/members`, {
      count: '1000',
      offset: String(offset),
      fields: 'members.email_address,members.timestamp_signup,members.timestamp_opt,total_items',
    });
    const members = (page?.members ?? []) as any[];
    for (const member of members) {
      const email = emailOf(member?.email_address);
      if (email) contacts.set(email, parseTime(member?.timestamp_signup) ?? parseTime(member?.timestamp_opt));
    }
    if (members.length < 1000 || offset + members.length >= num(page?.total_items)) break;
  }
  return contacts;
}

// ---------------------------------------------------------------- Clientes

interface RawClient {
  createdAt: number | null;
  name: string;
  email: string | null;
  origin: string | null;
  spots: number;
  charges: boolean;
  bookings: number;
}

function readClient(raw: any): RawClient {
  return {
    createdAt: parseTime(raw?.fecha_alta),
    name: clip(str(raw?.nombre) ?? 'Sin nombre', 80),
    email: emailOf(raw?.email),
    origin: originOf(raw?.origen),
    spots: num(raw?.plazas),
    charges: raw?.cobros_activos === true,
    bookings: num(raw?.reservas),
  };
}

/**
 * Cuenta propia o de prueba: un correo de la lista, de un dominio interno, o con «+prueba» / «+test»
 * (las direcciones de prueba de Gmail, como nombre+prueba@gmail.com).
 */
function isTestAccount(email: string | null): boolean {
  if (!email) return false;
  const { excludeEmails, excludeDomains } = config.plazafy;
  if (excludeEmails.includes(email)) return true;
  const [local, domain] = email.split('@');
  if (domain && excludeDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  return /\+(prueba|test)/.test(local ?? '');
}

/** Resta sin bajar de cero; null si Plazafy no dio la cifra. */
const minus = (value: number | null, less: number) => (value === null ? null : Math.max(0, value - less));

/** Las 00:00 de hoy en la hora de España (el contenedor del panel suele ir en UTC). */
const TIME_ZONE = process.env.PLAZAFY_TIME_ZONE || 'Europe/Madrid';
function startOfToday(now = Date.now()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return now - (((get('hour') * 60 + get('minute')) * 60 + get('second')) * 1000 + (now % 1000));
  } catch {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
}

async function loadClients(): Promise<PlazafyBlock<PlazafyClients>> {
  const { panelKey, mailchimpKey, mailchimpServer } = config.plazafy;
  if (!panelKey) return { state: 'unconfigured', missing: ['PLAZAFY_PANEL_KEY'] };

  const withMailchimp = Boolean(mailchimpKey && mailchimpServer);
  const [summary, meta] = await Promise.all([
    fetchSummary(),
    withMailchimp
      ? metaContacts().then(
          (contacts) => ({ contacts, note: null as string | null }),
          (error: unknown) => ({ contacts: null, note: `No se ha podido cruzar con Mailchimp: ${errorMessage(error)}` }),
        )
      : Promise.resolve({ contacts: null, note: null }),
  ]);

  const everyone = (Array.isArray(summary?.clientes) ? (summary.clientes as any[]) : []).map(readClient);
  everyone.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  // Las cuentas propias y de prueba no son clientes: fuera de la lista, del embudo y de las cifras.
  const tests = everyone.filter((c) => isTestAccount(c.email));
  const list = everyone.filter((c) => !isTestAccount(c.email));
  const now = Date.now();
  const testsSince = (days: number) => tests.filter((c) => c.createdAt !== null && c.createdAt >= now - days * 86_400_000).length;
  const users = minus(numOrNull(summary?.usuarios?.total), tests.length) ?? list.length;
  const warnings: string[] = [];
  // El resumen trae como mucho 500 clientes: si hay más, el embudo cuenta solo esos.
  const partial = list.length < users;
  if (partial) warnings.push(`El embudo y el cruce con Mailchimp cuentan los ${list.length} clientes más recientes de ${users}.`);

  const contacts = meta.contacts;
  const steps = (group: RawClient[]) => {
    const withSpot = group.filter((c) => c.spots > 0);
    const withCharges = withSpot.filter((c) => c.charges);
    const withBooking = withCharges.filter((c) => c.bookings > 0);
    return [group.length, withSpot.length, withCharges.length, withBooking.length];
  };
  const all = steps(list);
  const fromMeta = contacts ? steps(list.filter((c) => c.email && contacts.has(c.email))) : null;
  const funnelSteps: PlazafyFunnelStep[] = [
    ...(contacts ? [{ key: 'meta' as const, label: 'Formulario de Meta', meta: contacts.size, total: null }] : []),
    { key: 'registered', label: 'Registrados en Plazafy', meta: fromMeta?.[0] ?? null, total: partial ? users : all[0] },
    { key: 'spot', label: 'Con plaza publicada', meta: fromMeta?.[1] ?? null, total: all[1] },
    { key: 'charges', label: 'Con cobros activos', meta: fromMeta?.[2] ?? null, total: all[2] },
    { key: 'booking', label: 'Con alguna reserva', meta: fromMeta?.[3] ?? null, total: all[3] },
  ];

  const toUser = (c: RawClient): PlazafyClientUser => {
    const fromAds = Boolean(c.email && contacts?.has(c.email));
    return {
      createdAt: c.createdAt,
      name: c.name,
      email: c.email,
      origin: c.origin,
      fromMeta: fromAds,
      metaAt: fromAds && c.email ? (contacts?.get(c.email) ?? null) : null,
      spots: c.spots,
      chargesEnabled: c.charges,
      bookings: c.bookings,
    };
  };
  const recent: PlazafyClientUser[] = list.slice(0, RECENT_CLIENTS).map(toUser);
  // Los filtros «Sin plaza» y «Sin cobros» enseñan a todos, no solo a los últimos registrados.
  const pending: PlazafyClientUser[] = list.filter((c) => c.spots === 0 || !c.charges).map(toUser);

  return {
    state: 'ok',
    data: {
      users,
      new7d: minus(numOrNull(summary?.usuarios?.nuevos_7d), testsSince(7)),
      new30d: minus(numOrNull(summary?.usuarios?.nuevos_30d), testsSince(30)),
      spots: numOrNull(summary?.plazas?.total),
      visibleSpots: numOrNull(summary?.plazas?.visibles),
      bookings: numOrNull(summary?.reservas?.total),
      confirmedBookings: numOrNull(summary?.reservas?.confirmadas),
      revenue: numOrNull(summary?.ingresos),
      internalExcluded: numOrNull(summary?.internos_excluidos),
      testExcluded: tests.length,
      generatedAt: parseTime(summary?.generado),
      funnel: { mailchimp: Boolean(contacts), metaNote: meta.note, steps: funnelSteps },
      recent,
      pending,
      progress: {
        today: list.filter((c) => c.createdAt !== null && c.createdAt >= startOfToday(now)).length,
        withoutSpot: list.filter((c) => c.spots === 0).length,
        withoutCharges: list.filter((c) => c.spots > 0 && !c.charges).length,
      },
    },
    checkedAt: Date.now(),
    ...(warnings.length ? { warnings } : {}),
  };
}

// ---------------------------------------------------------------- Anuncios de Meta (opcional)

/*
 * Con META_ADS_TOKEN (token de solo lectura, permiso ads_read, de un usuario del sistema del Business Manager) se
 * leen los anuncios publicados de la cuenta y lo que han hecho hoy y en 7 días. La imagen de cada anuncio la pide
 * el servidor del panel y la sirve él (/api/plazafy/ads/:id/image): el navegador no sale del panel ni ve el token.
 */

function explainMeta(error: any, status: number): string {
  const code = Number(error?.code);
  const message = typeof error?.message === 'string' ? error.message : '';
  if (code === 190) return 'Meta dice que el token no es válido o ha caducado (META_ADS_TOKEN). Usa el de un usuario del sistema, que no caduca.';
  if (code === 10 || (code >= 200 && code < 300) || /permission/i.test(message)) {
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

const LEAD_TYPES = ['lead', 'onsite_conversion.lead_grouped', 'leadgen_grouped', 'offsite_conversion.fb_pixel_lead'];
const LANDING_TYPES = ['landing_page_view', 'omni_landing_page_view'];

const emptyMetrics = (): PlazafyAdsMetrics => ({ spend: 0, impressions: 0, clicks: 0, landingPageViews: 0, leads: 0 });

const metricsFrom = (row: any): PlazafyAdsMetrics => ({
  spend: num(row?.spend),
  impressions: num(row?.impressions),
  clicks: num(row?.inline_link_clicks),
  landingPageViews: actionValue(row?.actions, LANDING_TYPES),
  leads: actionValue(row?.actions, LEAD_TYPES),
});

const addMetrics = (a: PlazafyAdsMetrics, b: PlazafyAdsMetrics): PlazafyAdsMetrics => ({
  spend: a.spend + b.spend,
  impressions: a.impressions + b.impressions,
  clicks: a.clicks + b.clicks,
  landingPageViews: a.landingPageViews + b.landingPageViews,
  leads: a.leads + b.leads,
});

/** Estados de Meta que cuentan como «publicado» y cómo se enseñan. */
const PUBLISHED: Record<string, PlazafyAdState> = {
  ACTIVE: 'active',
  PREAPPROVED: 'active',
  PENDING_REVIEW: 'review',
  IN_PROCESS: 'review',
  WITH_ISSUES: 'issues',
  PENDING_BILLING_INFO: 'issues',
  DISAPPROVED: 'rejected',
};
const PAUSED = ['PAUSED', 'ADSET_PAUSED', 'CAMPAIGN_PAUSED'];

/** Imagen de cada anuncio publicado (id → dirección en Meta), para servirla desde el panel. */
const adImageUrls = new Map<string, string>();

/** A dónde lleva el anuncio, sin los parámetros de seguimiento. */
function linkOf(creative: any): string | null {
  const spec = creative?.object_story_spec;
  const raw = str(spec?.link_data?.link) ?? str(creative?.link_url) ?? str(spec?.video_data?.call_to_action?.value?.link);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return clip(raw, 120);
  }
}

const imageOf = (creative: any): string | null =>
  str(creative?.image_url) ?? str(creative?.object_story_spec?.link_data?.picture) ?? str(creative?.thumbnail_url);

async function loadAds(): Promise<PlazafyBlock<PlazafyAds>> {
  const { metaToken, metaAccount } = config.plazafy;
  if (!metaToken) return { state: 'unconfigured', missing: ['META_ADS_TOKEN'] };

  const insightFields = 'ad_id,spend,impressions,inline_link_clicks,actions';
  const [account, ads, week, today] = await Promise.all([
    graph(metaAccount, { fields: 'currency' }),
    graph(`${metaAccount}/ads`, {
      fields: 'id,name,effective_status,campaign{name},adset{name},creative{title,body,image_url,thumbnail_url,link_url,object_story_spec}',
      effective_status: JSON.stringify([...Object.keys(PUBLISHED), ...PAUSED]),
      limit: '200',
    }),
    graph(`${metaAccount}/insights`, { level: 'ad', date_preset: 'last_7d', fields: insightFields, limit: '500' }),
    graph(`${metaAccount}/insights`, { level: 'ad', date_preset: 'today', fields: insightFields, limit: '500' }),
  ]);

  const weekById = new Map<string, any>(((week?.data ?? []) as any[]).map((r) => [String(r.ad_id), r]));
  const todayById = new Map<string, any>(((today?.data ?? []) as any[]).map((r) => [String(r.ad_id), r]));

  let paused = 0;
  const list: PlazafyAd[] = [];
  const images = new Map<string, string>();
  for (const ad of (ads?.data ?? []) as any[]) {
    const status = str(ad?.effective_status) ?? '';
    const state = PUBLISHED[status];
    if (!state) {
      if (PAUSED.includes(status)) paused += 1;
      continue;
    }
    const id = String(ad.id);
    const found = imageOf(ad?.creative);
    const image = found && isMetaImageHost(found) ? found : null;
    if (image) images.set(id, image);
    list.push({
      id,
      name: clip(str(ad?.name) ?? id, 120),
      campaign: str(ad?.campaign?.name),
      adset: str(ad?.adset?.name),
      state,
      effectiveStatus: status,
      title: str(ad?.creative?.title) ? clip(ad.creative.title.trim(), 120) : null,
      body: str(ad?.creative?.body) ? clip(ad.creative.body.trim(), 400) : null,
      link: linkOf(ad?.creative),
      hasImage: Boolean(image),
      today: todayById.has(id) ? metricsFrom(todayById.get(id)) : emptyMetrics(),
      last7d: weekById.has(id) ? metricsFrom(weekById.get(id)) : emptyMetrics(),
    });
  }
  adImageUrls.clear();
  for (const [id, url] of images) adImageUrls.set(id, url);

  // Primero los que están saliendo y, dentro de cada grupo, los que más han gastado en la semana.
  const ORDER: PlazafyAdState[] = ['active', 'issues', 'review', 'rejected'];
  list.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.last7d.spend - a.last7d.spend || a.name.localeCompare(b.name, 'es'));

  // Los totales son de toda la cuenta (también lo que gastaron hoy los que ya están en pausa).
  const sum = (rows: any[]) => rows.reduce((acc: PlazafyAdsMetrics, row: any) => addMetrics(acc, metricsFrom(row)), emptyMetrics());
  return {
    state: 'ok',
    data: {
      currency: str(account?.currency) ?? 'EUR',
      ads: list,
      paused,
      totals: { today: sum((today?.data ?? []) as any[]), last7d: sum((week?.data ?? []) as any[]) },
    },
    checkedAt: Date.now(),
  };
}

/** Las imágenes de los anuncios solo pueden venir de los servidores de Meta. */
function isMetaImageHost(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && /(^|\.)(fbcdn\.net|facebook\.com|fbsbx\.com|cdninstagram\.com)$/i.test(hostname);
  } catch {
    return false;
  }
}

const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_CACHE_MS = 6 * 60 * 60_000;
const imageCache = new Map<string, { url: string; type: string; data: Buffer; at: number }>();

async function adImage(id: string): Promise<{ type: string; data: Buffer } | null> {
  const url = adImageUrls.get(id);
  if (!url || !isMetaImageHost(url)) return null;
  const hit = imageCache.get(id);
  if (hit && hit.url === url && Date.now() - hit.at < IMAGE_CACHE_MS) return hit;
  let response: Response;
  try {
    response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'image/*' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return hit ?? null;
  }
  const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!response.ok || !/^image\/(jpeg|png|webp|gif)$/.test(type)) {
    await response.body?.cancel().catch(() => undefined);
    return hit ?? null;
  }
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > IMAGE_MAX_BYTES) return hit ?? null;
  const entry = { url, type, data, at: Date.now() };
  imageCache.set(id, entry);
  // Solo se guardan las imágenes de los anuncios que siguen publicados.
  for (const key of imageCache.keys()) if (!adImageUrls.has(key)) imageCache.delete(key);
  return entry;
}

// ---------------------------------------------------------------- Rutas

// ---------------------------------------------------------------- Ruta de una visita a plazafy.es

/*
 * plazafy.es no está en tus servidores: entra por Cloudflare y la sirve Emergent. Su ruta no tiene NPM ni
 * contenedor, así que se comprueba lo que sí hay: DNS → Cloudflare → certificado → Emergent (la web) →
 * la API de Plazafy → la base de datos (que la API pueda leer las plazas).
 */
const PROBE_MS = 10_000;

interface Probe {
  status: number;
  ms: number;
  json: boolean;
  server: string;
  body: string;
}

async function probe(url: string): Promise<Probe> {
  const started = Date.now();
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: '*/*' }, signal: AbortSignal.timeout(PROBE_MS) });
  const body = await response.text().catch(() => '');
  return {
    status: response.status,
    ms: Date.now() - started,
    json: (response.headers.get('content-type') ?? '').includes('json'),
    server: (response.headers.get('server') ?? '').toLowerCase(),
    body: body.slice(0, 20_000),
  };
}

const probeError = (error: unknown) => {
  const name = (error as Error)?.name;
  const cause = String(((error as { cause?: { code?: string } })?.cause?.code ?? '')).toUpperCase();
  if (name === 'TimeoutError') return `no contesta en ${PROBE_MS / 1000} s`;
  if (cause.includes('CERT') || cause.includes('SSL') || cause.includes('TLS')) return 'falla el certificado';
  return 'no se puede conectar';
};

function connect(ip: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const socket = net.connect({ host: ip, port, timeout: PROBE_MS });
    socket.once('connect', () => {
      socket.destroy();
      resolve(Date.now() - started);
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    });
    socket.once('error', (error) => {
      socket.destroy();
      reject(error);
    });
  });
}

const dayFormat = (t: number) => new Date(t).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' });

export async function diagnosePlazafy(monitor: Monitor): Promise<Diagnosis> {
  const url = new URL(monitor.url);
  const base = `${url.protocol}//${url.host}`;
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
  const hosting = monitor.hostedBy || 'Emergent';
  const steps: RouteStep[] = [];
  const add = (id: RouteStepId, kind: string, label: string, status: RouteStep['status'], detail: string) => steps.push({ id, kind, label, status, detail });
  const ROUTE: [RouteStepId, string, string][] = [
    ['dns', 'DNS', 'DNS'],
    ['server', 'Red', 'Cloudflare'],
    ['tls', 'HTTPS', 'Certificado'],
    ['proxy', 'Alojamiento', hosting],
    ['container', 'Servidor', 'API'],
    ['app', 'Datos', 'Base de datos'],
  ];
  const TITLES: Record<RouteStepId, string> = {
    dns: 'Falla el DNS',
    server: 'No se llega a Cloudflare',
    tls: 'Falla el certificado',
    proxy: `Falla ${hosting}`,
    container: 'Falla la API de Plazafy',
    app: 'Falla la base de datos',
  };
  const finish = (): Diagnosis => {
    for (const [id, kind, label] of ROUTE) {
      if (id === 'tls' && url.protocol !== 'https:') continue;
      if (!steps.some((s) => s.id === id)) add(id, kind, label, 'skip', 'No se llega hasta aquí.');
    }
    const order = ROUTE.map(([id]) => id);
    steps.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    const failed = steps.find((s) => s.status === 'fail') ?? null;
    const warned = steps.find((s) => s.status === 'warn') ?? null;
    return {
      at: Date.now(),
      ok: !failed,
      failedAt: failed?.id ?? null,
      title: failed ? TITLES[failed.id] : warned ? 'Funciona, con algo raro' : 'La ruta completa funciona',
      summary: failed ? failed.detail : warned ? warned.detail : `La web, la API y la base de datos de Plazafy responden. Está alojada en ${hosting}, fuera de tus servidores.`,
      steps,
      action: null,
    };
  };

  /* 1. DNS */
  let ips: string[];
  try {
    ips = net.isIP(url.hostname) ? [url.hostname] : await dns.promises.resolve4(url.hostname);
    add('dns', 'DNS', 'DNS', 'ok', `${url.hostname} → ${ips.join(', ')}`);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    add('dns', 'DNS', 'DNS', 'fail', code === 'ENOTFOUND' || code === 'ENODATA' ? `${url.hostname} no tiene registro A: revisa el dominio en Cloudflare.` : 'Los servidores DNS no responden ahora mismo.');
    return finish();
  }

  // La portada se pide ya: su cabecera dice si delante está Cloudflare.
  const home = await probe(`${base}/`).catch((error: unknown) => error);
  const homeOk = !(home instanceof Error) && typeof (home as Probe).status === 'number';

  /* 2. Red de entrada (Cloudflare) */
  const edge = homeOk && (home as Probe).server.includes('cloudflare') ? 'Cloudflare' : ips[0];
  try {
    const ms = await connect(ips[0], port);
    add('server', 'Red', edge, 'ok', `Responde en el puerto ${port} (${ips[0]}, ${ms} ms).`);
  } catch {
    add('server', 'Red', edge, 'fail', `${ips[0]} no responde en el puerto ${port}: la entrada de la web no contesta.`);
    return finish();
  }

  /* 3. Certificado */
  if (url.protocol === 'https:') {
    const cert = monitor.cert;
    if (!homeOk && probeError(home) === 'falla el certificado') {
      add('tls', 'HTTPS', 'Certificado', 'fail', 'La conexión segura falla: el certificado no es válido.');
      return finish();
    }
    if (cert?.error) add('tls', 'HTTPS', 'Certificado', 'fail', cert.error);
    else if (cert?.expiresAt && cert.expiresAt < Date.now()) add('tls', 'HTTPS', 'Certificado', 'fail', `Caducó el ${dayFormat(cert.expiresAt)}.`);
    else if (cert?.expiresAt && cert.expiresAt - Date.now() < 14 * 86_400_000) add('tls', 'HTTPS', 'Certificado', 'warn', `Caduca pronto: el ${dayFormat(cert.expiresAt)}.`);
    else add('tls', 'HTTPS', 'Certificado', 'ok', cert?.expiresAt ? `Válido hasta el ${dayFormat(cert.expiresAt)}${cert.issuer ? ` (${cert.issuer})` : ''}.` : 'La conexión segura funciona.');
    if (steps.some((s) => s.status === 'fail')) return finish();
  }

  /* 4. Alojamiento: que Emergent sirva la web */
  if (!homeOk) {
    add('proxy', 'Alojamiento', hosting, 'fail', `${hosting} ${probeError(home)}: la web no carga.`);
    return finish();
  }
  const page = home as Probe;
  if (page.status >= 520 && page.status <= 530) {
    add('proxy', 'Alojamiento', hosting, 'fail', `Cloudflare no consigue llegar a ${hosting} (HTTP ${page.status}): la web no carga.`);
    return finish();
  }
  if (page.status >= 500) {
    add('proxy', 'Alojamiento', hosting, 'fail', `${hosting} responde con un error (HTTP ${page.status}): la web no carga.`);
    return finish();
  }
  add('proxy', 'Alojamiento', hosting, page.status >= 400 ? 'warn' : 'ok', page.status >= 400 ? `La portada responde HTTP ${page.status}.` : `Sirve la web en ${page.ms} ms.`);

  /* 5. API de Plazafy (sin clave basta: si contesta en JSON, el servidor está vivo) */
  const api = await probe(`${base}/api/panel/resumen`).catch((error: unknown) => error);
  if (api instanceof Error || !(api as Probe).json || (api as Probe).status >= 500) {
    const why = api instanceof Error ? probeError(api) : (api as Probe).status >= 500 ? `responde HTTP ${(api as Probe).status}` : 'no contesta (devuelve la página en vez de la API)';
    add('container', 'Servidor', 'API', 'fail', `El servidor de Plazafy ${why}: la web carga, pero no se puede registrar, publicar ni reservar.`);
    return finish();
  }
  add('container', 'Servidor', 'API', 'ok', `El servidor de Plazafy contesta en ${(api as Probe).ms} ms.`);

  /* 6. Base de datos: que la API pueda leer las plazas */
  const spots = await probe(`${base}/api/spots/featured`).catch((error: unknown) => error);
  if (spots instanceof Error || (spots as Probe).status >= 500) {
    const why = spots instanceof Error ? probeError(spots) : `HTTP ${(spots as Probe).status}`;
    add('app', 'Datos', 'Base de datos', 'fail', `La API contesta, pero no puede leer las plazas (${why}): seguramente falla la base de datos.`);
    return finish();
  }
  let count: number | null = null;
  try {
    const parsed = JSON.parse((spots as Probe).body);
    count = Array.isArray(parsed) ? parsed.length : Array.isArray(parsed?.spots) ? parsed.spots.length : null;
  } catch {
    /* no es JSON */
  }
  if ((spots as Probe).status >= 400 || count === null) {
    add('app', 'Datos', 'Base de datos', 'warn', `La lista de plazas responde HTTP ${(spots as Probe).status}, sin datos que leer.`);
  } else {
    add('app', 'Datos', 'Base de datos', 'ok', `Lee las plazas (${count === 1 ? '1 destacada' : `${count} destacadas`}) en ${(spots as Probe).ms} ms.`);
  }
  return finish();
}

/** Host de Plazafy (plazafy.es) si la sección está configurada; su web se vigila en Webs como las demás. */
export function plazafyHost(): string | null {
  if (!config.plazafy.panelKey) return null;
  try {
    return new URL(config.plazafy.url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/*
 * La antigua lista de pendientes (tabla plazafy_tasks) ya no se usa. Si la tabla existe en la base de datos,
 * se deja como está.
 */
export function createPlazafyService() {
  const clients = cached(loadClients);
  const ads = cached(loadAds);

  const router = express.Router();

  router.get('/', async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const force = req.query.refresh === '1';
      const [clientsBlock, adsBlock] = await Promise.all([clients(force), ads(force)]);
      const summary: PlazafySummary = {
        clients: clientsBlock,
        ads: adsBlock,
        cacheMinutes: Math.round(config.plazafy.cacheMs / 60_000),
      };
      res.json(summary);
    } catch (error) {
      next(error);
    }
  });

  /** Imagen de un anuncio publicado, pedida a Meta por el servidor del panel. */
  router.get('/ads/:id/image', async (req, res, next) => {
    try {
      const id = String(req.params.id);
      if (!/^\d{1,30}$/.test(id)) return res.status(400).end();
      if (!adImageUrls.has(id)) await ads();
      const image = await adImage(id);
      if (!image) return res.status(404).end();
      res.setHeader('Content-Type', image.type);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(image.data);
    } catch (error) {
      next(error);
    }
  });

  return { router };
}
