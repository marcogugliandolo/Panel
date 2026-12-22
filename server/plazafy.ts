/*
 * Sección Plazafy: los clientes de plazafy.es (cifras de la plataforma, embudo de trazabilidad y últimos registrados).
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
import dns from 'node:dns';
import net from 'node:net';
import type { PlazafyBlock, PlazafyClientUser, PlazafyClients, PlazafyFunnelStep, PlazafySummary } from '../shared/plazafy';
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

  const recent: PlazafyClientUser[] = list.slice(0, RECENT_CLIENTS).map((c) => {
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
  });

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
    },
    checkedAt: Date.now(),
    ...(warnings.length ? { warnings } : {}),
  };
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

  const router = express.Router();

  router.get('/', async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const summary: PlazafySummary = {
        clients: await clients(req.query.refresh === '1'),
        cacheMinutes: Math.round(config.plazafy.cacheMs / 60_000),
      };
      res.json(summary);
    } catch (error) {
      next(error);
    }
  });

  return { router };
}
