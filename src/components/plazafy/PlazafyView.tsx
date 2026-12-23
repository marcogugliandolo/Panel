import { AlertTriangle, Bot, ChevronLeft, ChevronRight, Copy, ExternalLink, Maximize2, Megaphone, RefreshCw, Settings2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PlazafyAd, PlazafyAds, PlazafyAdsMetrics, PlazafyBlock, PlazafyClientUser, PlazafyClients } from '../../../shared/plazafy';
import type { Monitor } from '../../../shared/types';
import { api } from '../../api';
import { formatPercent, timeAgo } from '../../lib/format';
import { usePolling } from '../../lib/hooks';
import { MONITOR_META, type Tone } from '../../lib/status';
import { cn } from '../../lib/utils';
import { Button, Spinner, useToast } from '../ui';
import { SiteName, uptimeTone } from '../webs/WebsView';
import { AGENTS, activeAgents, agentStatus, nextRun } from './agents';

/** El servidor guarda los datos unos minutos: pedirlos más a menudo no trae nada nuevo. */
const POLL_MS = 2 * 60_000;

// ---------------------------------------------------------------- Números y fechas en español

// es-ES no pone el punto de los miles con 4 cifras (1234); «always» lo fuerza (1.234). Donde no se entienda, queda el formato normal.
const ALWAYS_GROUP = { useGrouping: 'always' } as unknown as Intl.NumberFormatOptions;
const integerFormat = new Intl.NumberFormat('es-ES', { ...ALWAYS_GROUP, maximumFractionDigits: 0 });
const euroFormat = new Intl.NumberFormat('es-ES', { ...ALWAYS_GROUP, style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });

const num = (value: number | null | undefined) => (value === null || value === undefined ? '—' : integerFormat.format(value));
const euros = (value: number | null | undefined) => (value === null || value === undefined ? '—' : euroFormat.format(value));
const clock = (timestamp: number) => new Date(timestamp).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });

/** «hoy, 14:05», «ayer, 09:12», «12 dic» o «12 dic 2025». */
function day(timestamp: number | null, now: number): string {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (timestamp >= startOfToday) return `hoy, ${clock(timestamp)}`;
  if (timestamp >= startOfToday - 86_400_000) return `ayer, ${clock(timestamp)}`;
  return date.toLocaleDateString('es-ES', {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** «1 contacto», «3 contactos». */
const count = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

const shortDay = (timestamp: number) => new Date(timestamp).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });

// ---------------------------------------------------------------- Vista

type Tab = 'resumen' | 'clientes' | 'anuncios' | 'agentes';
const TAB_KEY = 'panel.plazafy.tab';

function savedTab(): Tab {
  try {
    const value = localStorage.getItem(TAB_KEY);
    if (value === 'resumen' || value === 'clientes' || value === 'anuncios' || value === 'agentes') return value;
  } catch {
    /* sin almacenamiento: se empieza por el resumen */
  }
  return 'resumen';
}

export function PlazafyView({ now, monitors, onOpenWeb }: { now: number; monitors: Monitor[] | null; onOpenWeb: (id: number) => void }) {
  const query = usePolling(() => api.plazafy(), POLL_MS);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<Tab>(savedTab);
  const toast = useToast();
  const block = query.data?.clients ?? null;
  const ads = query.data?.ads ?? null;
  const clients = block?.state === 'ok' ? block.data : null;
  const updatedAt = block && block.state !== 'unconfigured' ? block.checkedAt : ads && ads.state !== 'unconfigured' ? ads.checkedAt : null;

  function choose(next: Tab) {
    setTab(next);
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      /* no pasa nada si no se guarda */
    }
  }

  async function refresh() {
    setRefreshing(true);
    try {
      query.setData(await api.plazafy(true));
    } catch (error) {
      toast(error instanceof Error ? error.message : 'No se pudo actualizar', 'bad');
    } finally {
      setRefreshing(false);
    }
  }

  const tabs: { value: Tab; label: string; badge?: string }[] = [
    { value: 'resumen', label: 'Resumen' },
    { value: 'clientes', label: 'Clientes', badge: clients?.progress?.today ? `+${num(clients.progress.today)}` : undefined },
    { value: 'anuncios', label: 'Anuncios', badge: ads?.state === 'ok' ? num(ads.data.ads.length) : undefined },
    { value: 'agentes', label: 'Agentes', badge: num(activeAgents) },
  ];

  return (
    <div className="scrollbar-thin h-full overflow-x-hidden overflow-y-auto">
      <div className="mx-auto max-w-[1280px] space-y-4 px-3 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-4 md:px-8 md:py-6">
        <header className="space-y-1">
          <div className="flex items-center justify-between gap-3">
            <h2 className="min-w-0">
              <a href="https://plazafy.es" target="_blank" rel="noreferrer" className="group inline-flex items-center gap-2 rounded-lg py-1" title="Abrir plazafy.es">
                <img src="/plazafy-logo.png" alt="Plazafy" width={399} height={120} className="h-7 w-auto shrink-0 sm:h-8" />
                <ExternalLink size={12} className="shrink-0 text-ink-3 transition-colors group-hover:text-ink" aria-hidden />
              </a>
            </h2>
            <Button size="sm" icon={<RefreshCw size={14} aria-hidden />} loading={refreshing} onClick={refresh}>
              Actualizar
            </Button>
          </div>
          <p className="text-[12px] text-ink-3" aria-live="polite">
            {updatedAt ? (
              <>
                Actualizado a las <span className="font-mono text-ink-2">{clock(updatedAt)}</span> · {timeAgo(updatedAt, now)}
                <span className="max-sm:hidden"> · se renueva cada {query.data?.cacheMinutes ?? 10} min</span>
              </>
            ) : query.data ? (
              'Sin datos todavía'
            ) : (
              'Consultando…'
            )}
          </p>
        </header>

        <nav role="tablist" aria-label="Secciones de Plazafy" className="grid grid-cols-4 gap-0.5 rounded-xl border border-line bg-bg p-1 sm:inline-grid sm:w-auto sm:min-w-[540px]">
          {tabs.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={tab === t.value}
              onClick={() => choose(t.value)}
              className={cn(
                'inline-flex h-9 min-w-0 items-center justify-center gap-1 rounded-lg px-1 text-[12.5px] font-medium transition-colors sm:gap-1.5 sm:px-3 sm:text-[13px]',
                tab === t.value ? 'bg-surface-3 text-ink shadow-sm' : 'text-ink-3 hover:text-ink-2',
              )}
            >
              {t.label}
              {t.badge && (
                <span className={cn('rounded-full px-1.5 font-mono text-[10.5px] tabular-nums', tab === t.value ? 'bg-white/10 text-ink-2' : 'bg-white/[0.05] text-ink-3')}>
                  {t.badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        {query.data && query.error && <WarnBox message={`No se ha podido actualizar (${query.error}). Se ven los últimos datos.`} />}

        {!query.data ? (
          query.error ? <ErrorBox message={query.error} /> : <Spinner label="Consultando Plazafy" />
        ) : tab === 'resumen' ? (
          <div className="space-y-4">
            <StatusPanel monitors={monitors} block={block} ads={ads} onOpenWeb={onOpenWeb} onOpenAgents={() => choose('agentes')} />
            <div className="grid items-start gap-3 sm:gap-4 lg:grid-cols-2">
              {block && <ClientsSummary block={block} now={now} onOpen={() => choose('clientes')} />}
              {ads && <AdsSummary block={ads} clients={clients} onOpen={() => choose('anuncios')} />}
            </div>
          </div>
        ) : tab === 'clientes' ? (
          block && <ClientsBlock block={block} now={now} />
        ) : tab === 'agentes' ? (
          <AgentsBlock ads={ads} now={now} />
        ) : (
          ads && <AdsBlock block={ads} clients={clients} />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Resumen

/** Bloque sin datos (sin configurar, a medias o con error), en pequeño para el resumen. */
function BlockNotice({ block, missingHint }: { block: PlazafyBlock<unknown>; missingHint: string }) {
  if (block.state === 'unconfigured') {
    return <SetupBox title={`Sin configurar · ${block.missing.length === 1 ? 'falta' : 'faltan'} ${block.missing.join(' y ')}`}>{missingHint}</SetupBox>;
  }
  if (block.state === 'setup') return <SetupBox title="Aún sin datos">{block.message}</SetupBox>;
  if (block.state === 'error') return <ErrorBox message={block.error} />;
  return null;
}

function OpenButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-1 text-[12px] text-ink-3 transition-colors hover:bg-white/[0.04] hover:text-ink">
      {children}
      <ChevronRight size={13} aria-hidden />
    </button>
  );
}

const CLIENTS_HINT = 'Añádela en el stack del panel en Portainer, con la misma clave que tenga Plazafy.';
const ADS_HINT = 'Añade en el stack del panel el token de solo lectura (ads_read) de un usuario del sistema de Meta.';

function ClientsSummary({ block, now, onOpen }: { block: PlazafyBlock<PlazafyClients>; now: number; onOpen: () => void }) {
  if (block.state !== 'ok') {
    return (
      <Panel title="Clientes">
        <BlockNotice block={block} missingHint={CLIENTS_HINT} />
      </Panel>
    );
  }
  const c = block.data;
  return (
    <Panel title="Clientes" subtitle="Registrados en plazafy.es" action={<OpenButton onClick={onOpen}>Ver clientes</OpenButton>}>
      <Figures
        figures={[
          { label: 'Usuarios', value: num(c.users), hint: c.new7d !== null ? `${num(c.new7d)} nuevos en 7 días` : undefined },
          { label: 'Registrados hoy', value: num(c.progress?.today ?? 0), tone: c.progress?.today ? 'ok' : undefined },
          { label: 'Plazas visibles', value: num(c.visibleSpots), hint: c.spots !== null ? `de ${count(c.spots, 'publicada', 'publicadas')}` : undefined },
          { label: 'Reservas', value: num(c.bookings), hint: c.revenue !== null ? `${euros(c.revenue)} de ingresos` : undefined },
        ]}
      />
      {c.progress && (c.progress.withoutSpot > 0 || c.progress.withoutCharges > 0) && (
        <div className="mt-3 space-y-1.5 rounded-lg border border-warn/20 bg-warn/[0.05] px-3 py-2 text-[12px] leading-5">
          <p className="font-medium text-warn">Se han quedado a medias</p>
          {c.progress.withoutSpot > 0 && (
            <p className="text-ink-2">
              <span className="font-mono text-ink">{num(c.progress.withoutSpot)}</span> {c.progress.withoutSpot === 1 ? 'registrado sin publicar su plaza' : 'registrados sin publicar su plaza'}
            </p>
          )}
          {c.progress.withoutCharges > 0 && (
            <p className="text-ink-2">
              <span className="font-mono text-ink">{num(c.progress.withoutCharges)}</span> con plaza pero sin activar los cobros (su plaza no se ve)
            </p>
          )}
        </div>
      )}
      {c.recent.length > 0 && (
        <div className="mt-3">
          <p className="label-caps mb-1.5">Últimos registros</p>
          <ul className="divide-y divide-line/60 rounded-lg border border-line">
            {c.recent.slice(0, 3).map((client, i) => {
              const next = nextStep(client);
              return (
                <li key={`${client.email ?? client.name}-${i}`} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-ink">{client.name}</span>
                    <span className={cn('block truncate text-[11px]', next?.tone === 'warn' ? 'text-warn' : 'text-ink-3')}>{next ? next.text : 'Con reservas'}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-ink-3 tabular-nums">{day(client.createdAt, now)}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Panel>
  );
}

/** El anuncio que trae visitas más baratas (con al menos 5 visitas en la semana). */
function bestAd(ads: PlazafyAd[]): PlazafyAd | null {
  let best: PlazafyAd | null = null;
  for (const ad of ads) {
    if (ad.last7d.landingPageViews < 5) continue;
    if (!best || ad.last7d.spend / ad.last7d.landingPageViews < best.last7d.spend / best.last7d.landingPageViews) best = ad;
  }
  return best;
}

function AdsSummary({ block, clients, onOpen }: { block: PlazafyBlock<PlazafyAds>; clients: PlazafyClients | null; onOpen: () => void }) {
  if (block.state !== 'ok') {
    return (
      <Panel title="Anuncios">
        <BlockNotice block={block} missingHint={ADS_HINT} />
      </Panel>
    );
  }
  const a = block.data;
  const money = currencyFormat(a.currency);
  const review = a.ads.filter((ad) => ad.state === 'review').length;
  const problems = a.ads.filter((ad) => ad.state === 'issues' || ad.state === 'rejected').length;
  const best = bestAd(a.ads);
  const subtitle = [`${a.ads.length === 1 ? '1 publicado' : `${num(a.ads.length)} publicados`}`, review ? `${num(review)} en revisión` : null, a.paused ? `${num(a.paused)} en pausa` : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <Panel title="Anuncios" subtitle={subtitle} action={<OpenButton onClick={onOpen}>Ver anuncios</OpenButton>}>
      <Figures figures={adFigures(a, money)} />
      {problems > 0 && (
        <div className="mt-3">
          <WarnBox message={problems === 1 ? 'Hay 1 anuncio rechazado o con problemas: míralo en «Anuncios».' : `Hay ${num(problems)} anuncios rechazados o con problemas: míralos en «Anuncios».`} />
        </div>
      )}
      <AdsVsClients ads={a} clients={clients} />
      {best && (
        <p className="mt-3 text-[12px] leading-5 text-ink-2">
          <span className="text-ink-3">El que mejor va esta semana: </span>
          <span className="text-ink">{best.name}</span>
          <span className="font-mono text-ink-3"> · {money.format(best.last7d.spend / best.last7d.landingPageViews)}/visita</span>
        </p>
      )}
    </Panel>
  );
}

const adFigures = (a: PlazafyAds, money: Intl.NumberFormat): Figure[] => [
    { label: 'Gasto hoy', value: money.format(a.totals.today.spend) },
    { label: 'Visitas hoy', value: num(a.totals.today.landingPageViews), hint: a.totals.today.leads ? count(a.totals.today.leads, 'contacto', 'contactos') : undefined },
    { label: 'Gasto 7 días', value: money.format(a.totals.last7d.spend) },
    {
      label: 'Visitas 7 días',
      value: num(a.totals.last7d.landingPageViews),
      hint: a.totals.last7d.leads
        ? count(a.totals.last7d.leads, 'contacto', 'contactos')
        : a.totals.last7d.landingPageViews
          ? `${money.format(a.totals.last7d.spend / a.totals.last7d.landingPageViews)}/visita`
          : undefined,
    },
  ];

/** Visitas de los anuncios frente a registros en Plazafy (los dos en 7 días). */
function AdsVsClients({ ads, clients }: { ads: PlazafyAds; clients: PlazafyClients | null }) {
  const visits = ads.totals.last7d.landingPageViews;
  const registered = clients?.new7d ?? null;
  if (registered === null) return null;
  const per = registered && visits ? Math.round(visits / registered) : null;
  return (
    <p className="mt-3 rounded-lg border border-line bg-bg/60 px-3 py-2 text-[12px] leading-relaxed text-ink-2">
      En 7 días: <span className="font-mono text-ink">{num(visits)}</span> visitas desde los anuncios y <span className="font-mono text-ink">{num(registered)}</span>{' '}
      {registered === 1 ? 'registrado' : 'registrados'} en Plazafy{per ? <span className="text-ink-3"> (uno por cada {num(per)} visitas)</span> : null}.
      <span className="block text-ink-3">Los registros cuentan todas las altas, vengan o no de un anuncio.</span>
    </p>
  );
}

// ---------------------------------------------------------------- Pestaña Clientes

type ClientFilter = 'all' | 'new' | 'noSpot' | 'noCharges';

const CLIENT_FILTERS: { value: ClientFilter; label: string; test: (c: PlazafyClientUser, now: number) => boolean }[] = [
  { value: 'all', label: 'Todos', test: () => true },
  { value: 'new', label: 'Nuevos', test: (c, now) => c.createdAt !== null && now - c.createdAt < 86_400_000 },
  { value: 'noSpot', label: 'Sin plaza', test: (c) => c.spots === 0 },
  { value: 'noCharges', label: 'Sin cobros', test: (c) => c.spots > 0 && !c.chargesEnabled },
];

/** «Sin plaza» y «Sin cobros» miran a todos los clientes (pending); «Todos» y «Nuevos», a los últimos registrados. */
const IS_PENDING_FILTER = (value: ClientFilter) => value === 'noSpot' || value === 'noCharges';

function ClientsBlock({ block, now }: { block: PlazafyBlock<PlazafyClients>; now: number }) {
  const [filter, setFilter] = useState<ClientFilter>('all');
  const toast = useToast();
  if (block.state !== 'ok') return <BlockNotice block={block} missingHint={CLIENTS_HINT} />;

  const c = block.data;
  const source = (value: ClientFilter) => (IS_PENDING_FILTER(value) && c.pending ? c.pending : c.recent);
  const active = CLIENT_FILTERS.find((f) => f.value === filter) ?? CLIENT_FILTERS[0];
  const shown = source(active.value).filter((client) => active.test(client, now));
  const pendingView = IS_PENDING_FILTER(active.value) && Boolean(c.pending);
  const emails = [...new Set(shown.map((client) => client.email).filter((e): e is string => Boolean(e)))];
  const title = !pendingView ? 'Últimos registrados' : active.value === 'noSpot' ? 'Sin plaza publicada' : 'Sin cobros activos';
  const subtitle = pendingView
    ? `Todos los registrados en este grupo (${num(shown.length)})`
    : c.recent.length
      ? `Los ${c.recent.length} más recientes`
      : undefined;
  const copyAction =
    pendingView && emails.length > 0 ? (
      <Button
        size="sm"
        icon={<Copy size={14} aria-hidden />}
        onClick={() =>
          navigator.clipboard
            .writeText(emails.join(', '))
            .then(() => toast(emails.length === 1 ? 'Correo copiado' : `${emails.length} correos copiados`))
            .catch(() => toast('No se pudieron copiar', 'bad'))
        }
      >
        Copiar correos
      </Button>
    ) : undefined;
  return (
    <div className="space-y-4">
      <FigureStrip
        className="grid-cols-3 lg:grid-cols-6"
        figures={[
          { label: 'Usuarios', value: num(c.users) },
          { label: 'Nuevos 7 días', value: num(c.new7d), tone: c.new7d ? 'ok' : undefined },
          { label: 'Nuevos 30 días', value: num(c.new30d) },
          { label: 'Plazas', value: num(c.spots), hint: c.visibleSpots !== null ? count(c.visibleSpots, 'visible', 'visibles') : undefined },
          { label: 'Reservas', value: num(c.bookings), hint: c.confirmedBookings !== null ? count(c.confirmedBookings, 'confirmada', 'confirmadas') : undefined },
          { label: 'Ingresos', value: euros(c.revenue) },
        ]}
      />

      <div className="grid items-start gap-3 sm:gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title={title} subtitle={subtitle} action={copyAction}>
          {c.recent.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-4 py-5 text-center text-[13px] text-ink-3">Todavía no hay clientes registrados.</p>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filtrar clientes">
                {CLIENT_FILTERS.map((f) => {
                  const n = source(f.value).filter((client) => f.test(client, now)).length;
                  const on = f.value === filter;
                  return (
                    <button
                      key={f.value}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setFilter(f.value)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors',
                        on ? 'border-accent/40 bg-accent/10 text-ink' : 'border-line text-ink-3 hover:text-ink-2',
                      )}
                    >
                      {f.label}
                      <span className="font-mono text-[11px] tabular-nums">{num(n)}</span>
                    </button>
                  );
                })}
              </div>
              {shown.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line px-4 py-4 text-center text-[13px] text-ink-3">{pendingView ? 'Nadie está en este grupo.' : 'Ninguno de los últimos registrados está en este grupo.'}</p>
              ) : (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {shown.map((client, i) => (
                    <ClientItem key={`${client.email ?? client.name}-${i}`} client={client} now={now} />
                  ))}
                </ul>
              )}
            </>
          )}
        </Panel>
        <Panel title="Embudo" subtitle={c.funnel.mailchimp ? 'De los que dejaron sus datos en el formulario de Meta' : 'De todos los clientes registrados'}>
          <Funnel funnel={c.funnel} />
          {c.funnel.metaNote && (
            <div className="mt-3">
              <WarnBox message={c.funnel.metaNote} />
            </div>
          )}
        </Panel>

      </div>

      {block.warnings?.map((w) => <WarnBox key={w} message={w} />)}
    </div>
  );
}

// ---------------------------------------------------------------- Estado

/** Color del punto de estado (como en Webs). */
const DOT: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', idle: 'bg-ink-3' };

/** plazafy.es y sus subdominios (agente, analisis…), tal como se vigilan en Webs. */
function isPlazafyWeb(m: Monitor): boolean {
  try {
    const host = new URL(m.url).hostname.toLowerCase();
    return host === 'plazafy.es' || host.endsWith('.plazafy.es');
  } catch {
    return false;
  }
}

const isMainWeb = (m: Monitor) => m.name.toLowerCase() === 'plazafy.es';

/**
 * Si algo de Plazafy está caído: sus webs (las mismas comprobaciones, barras y avisos que en Webs) y el
 * resumen de datos que lee esta sección. Cada web abre su ficha en Webs.
 */
/** Estado de un bloque de datos para la lista de «Estado». */
function sourceRow(block: PlazafyBlock<unknown> | null): { tone: Tone; label: string; detail: string | null } {
  if (!block) return { tone: 'idle', label: '…', detail: null };
  if (block.state === 'ok') return { tone: 'ok', label: 'OK', detail: null };
  if (block.state === 'error') return { tone: 'bad', label: 'Falla', detail: block.error };
  if (block.state === 'setup') return { tone: 'warn', label: 'Revisar', detail: block.message };
  return { tone: 'idle', label: 'Sin configurar', detail: `Falta ${block.missing.join(' y ')} en el stack del panel.` };
}

function StatusPanel({
  monitors,
  block,
  ads,
  onOpenWeb,
  onOpenAgents,
}: {
  monitors: Monitor[] | null;
  block: PlazafyBlock<PlazafyClients> | null;
  ads: PlazafyBlock<PlazafyAds> | null;
  onOpenWeb: (id: number) => void;
  onOpenAgents: () => void;
}) {
  const bars = usePolling(() => api.webBars(), 60_000);
  const webs = useMemo(
    () =>
      (monitors ?? [])
        .filter(isPlazafyWeb)
        .sort(
          (a, b) =>
            Number(isMainWeb(b)) - Number(isMainWeb(a)) || Number(b.status === 'down') - Number(a.status === 'down') || a.name.localeCompare(b.name),
        ),
    [monitors],
  );

  const sources = [
    { name: 'Datos de clientes', ...sourceRow(block) },
    { name: 'Datos de anuncios', ...sourceRow(ads) },
  ];
  // Los anuncios rechazados ya cuentan en «Datos de anuncios» y en su resumen: aquí solo se señalan, sin sumar otro aviso.
  const adsAgent = agentStatus(AGENTS[0], ads);
  const agentsTone: Tone = adsAgent.tone === 'warn' ? 'warn' : 'ok';

  const down = webs.filter((m) => m.status === 'down').length + sources.filter((d) => d.tone === 'bad').length;
  const warn = webs.filter((m) => m.status === 'warning').length + sources.filter((d) => d.tone === 'warn').length;
  const summary =
    monitors === null ? (
      <span className="text-ink-3">Comprobando…</span>
    ) : down ? (
      <span className="font-medium text-bad">{down === 1 ? '1 caída' : `${down} caídas`}</span>
    ) : warn ? (
      <span className="font-medium text-warn">{warn === 1 ? '1 aviso' : `${warn} avisos`}</span>
    ) : (
      <span className="text-ok">Todo funciona</span>
    );

  return (
    <section className="overflow-hidden rounded-xl border border-line bg-surface" aria-label="Estado de Plazafy">
      <header className="flex items-baseline justify-between gap-3 border-b border-line px-3.5 py-2.5 sm:px-4">
        <h3 className="text-sm font-semibold text-ink">Estado</h3>
        <span className="text-[12px]" aria-live="polite">
          {summary}
        </span>
      </header>
      <ul>
        {webs.map((m) => {
          const meta = MONITOR_META[m.status];
          const row = bars.data?.[m.id];
          return (
            <li key={m.id} className="border-t border-line/60 first:border-t-0">
              <button
                type="button"
                onClick={() => onOpenWeb(m.id)}
                title={`Ver ${m.name} en Webs`}
                className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-white/[0.03] sm:px-4"
              >
                <span className={cn('size-2 shrink-0 rounded-full', DOT[meta.tone])} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] leading-5">
                    <SiteName name={m.name} />
                  </span>
                  <span className={cn('block truncate text-[11px] leading-4', m.status === 'down' ? 'font-medium text-bad' : m.status === 'warning' ? 'text-warn' : 'text-ink-3')}>
                    {m.status === 'down' && m.diagnosis && !m.diagnosis.ok ? `${meta.label} · ${m.diagnosis.title}` : meta.label}
                  </span>
                </span>
                <span className="flex h-3 w-[60px] shrink-0 items-end gap-px" aria-hidden>
                  {(row ?? Array.from({ length: 24 }, () => ({ t: 0, uptime: null }))).map((b, i) => (
                    <span key={i} className={cn('h-full flex-1 rounded-[1px]', uptimeTone(b.uptime))} />
                  ))}
                </span>
                <span className="w-10 shrink-0 text-right font-mono text-[10.5px] text-ink-3 tabular-nums">{formatPercent(m.uptime24h, 1)}</span>
                <ChevronRight size={14} className="shrink-0 text-ink-3" aria-hidden />
              </button>
            </li>
          );
        })}
        {sources.map((d) => (
          <li key={d.name} className="border-t border-line/60 first:border-t-0">
            <div className="flex items-center gap-2.5 px-3.5 py-2 sm:px-4">
              <span className={cn('size-2 shrink-0 rounded-full', DOT[d.tone])} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] leading-5 text-ink">{d.name}</span>
                {d.detail && <span className={cn('block text-[11px] leading-4 break-words', d.tone === 'bad' ? 'text-bad' : d.tone === 'warn' ? 'text-warn' : 'text-ink-3')}>{d.detail}</span>}
              </span>
              <span
                className={cn(
                  'shrink-0 font-mono text-[12px] font-semibold',
                  d.tone === 'ok' ? 'text-ok' : d.tone === 'bad' ? 'text-bad' : d.tone === 'warn' ? 'text-warn' : 'text-ink-3',
                )}
              >
                {d.label}
              </span>
            </div>
          </li>
        ))}
        <li className="border-t border-line/60 first:border-t-0">
          <button
            type="button"
            onClick={onOpenAgents}
            title="Ver los agentes"
            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-white/[0.03] sm:px-4"
          >
            <span className={cn('size-2 shrink-0 rounded-full', DOT[agentsTone])} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] leading-5 text-ink">Agentes</span>
              <span className={cn('block truncate text-[11px] leading-4', agentsTone === 'warn' ? 'text-warn' : 'text-ink-3')}>
                {agentsTone === 'warn' ? (adsAgent.detail ?? 'Revisar') : `${num(activeAgents)} funcionando solos`}
              </span>
            </span>
            <span className={cn('shrink-0 font-mono text-[12px] font-semibold', agentsTone === 'warn' ? 'text-warn' : 'text-ok')}>{agentsTone === 'warn' ? 'Aviso' : 'OK'}</span>
            <ChevronRight size={14} className="shrink-0 text-ink-3" aria-hidden />
          </button>
        </li>
      </ul>
      {monitors !== null && !webs.some(isMainWeb) && (
        <p className="border-t border-line/60 px-3.5 py-2 text-[11px] text-ink-3 sm:px-4">plazafy.es todavía no está en Webs: se añade sola al reiniciar el panel.</p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Embudo

function Funnel({ funnel }: { funnel: PlazafyClients['funnel'] }) {
  const fromMeta = funnel.mailchimp;
  const valueOf = (step: (typeof funnel.steps)[number]) => (fromMeta ? step.meta : step.total);
  const base = valueOf(funnel.steps[0]) ?? 0;
  return (
    <ol className="space-y-3">
      {funnel.steps.map((step, i) => {
        const value = valueOf(step);
        // Todos los porcentajes sobre el primer paso, igual que el ancho de las barras.
        const share = i > 0 && value !== null && base > 0 ? (value / base) * 100 : null;
        const width = value !== null && base > 0 ? Math.max(value > 0 ? 3 : 0, (value / base) * 100) : 0;
        return (
          <li key={step.key}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 text-[13px] text-ink-2">{step.label}</span>
              <span className="shrink-0 font-mono tabular-nums">
                <span className="text-[15px] font-semibold text-ink">{num(value)}</span>
                {share !== null && <span className="ml-1.5 text-[11px] text-ink-3">{formatPercent(share, 0)}</span>}
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden>
              <div className="h-full rounded-full bg-series" style={{ width: `${width}%` }} />
            </div>
            {fromMeta && step.total !== null && <p className="mt-0.5 text-[11px] text-ink-3">{num(step.total)} en total</p>}
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------- Clientes

function Chip({ children, tone, className }: { children: React.ReactNode; tone?: Tone | 'info'; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] whitespace-nowrap',
        tone === 'ok'
          ? 'border-ok/25 bg-ok/[0.07] text-ok'
          : tone === 'warn'
            ? 'border-warn/25 bg-warn/[0.07] text-warn'
            : tone === 'bad'
              ? 'border-bad/25 bg-bad/[0.07] text-bad'
              : tone === 'info'
            ? 'border-info/30 bg-info/[0.08] text-info'
            : tone === 'idle'
              ? 'border-line text-ink-3'
              : 'border-line bg-white/[0.03] text-ink-2',
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Siguiente paso que le falta a un cliente (o null si ya tiene reservas). */
function nextStep(client: PlazafyClientUser): { text: string; tone: 'warn' | 'idle' } | null {
  if (client.spots === 0) return { text: 'Le falta publicar su plaza', tone: 'warn' };
  if (!client.chargesEnabled) return { text: 'Le falta activar los cobros: su plaza aún no se ve', tone: 'warn' };
  if (client.bookings === 0) return { text: 'Plaza visible, esperando su primera reserva', tone: 'idle' };
  return null;
}

function ClientItem({ client, now }: { client: PlazafyClientUser; now: number }) {
  const isNew = client.createdAt !== null && now - client.createdAt < 86_400_000;
  const next = nextStep(client);
  return (
    <li className={cn('min-w-0 rounded-lg border bg-bg/60 px-3 py-2.5', isNew ? 'border-ok/40' : 'border-line')}>
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <p className="truncate text-[13px] font-medium text-ink" title={client.name}>
          {client.name}
        </p>
        <span className="shrink-0 font-mono text-[11px] text-ink-3 tabular-nums" title={client.createdAt ? new Date(client.createdAt).toLocaleString('es-ES') : undefined}>
          {day(client.createdAt, now)}
        </span>
      </div>
      {client.email && (
        <a href={`mailto:${client.email}`} className="block truncate font-mono text-[11px] text-ink-3 hover:text-ink-2">
          {client.email}
        </a>
      )}
      <div className="mt-2 flex flex-wrap gap-1">
        {client.fromMeta && (
          <Chip tone="info">
            <Megaphone size={10} className="shrink-0" aria-hidden />
            <span className="truncate">Anuncio de Meta{client.metaAt ? ` · ${shortDay(client.metaAt)}` : ''}</span>
          </Chip>
        )}
        {client.origin && <Chip>Alta por {client.origin}</Chip>}
        {client.spots > 0 ? <Chip>{client.spots === 1 ? '1 plaza' : `${num(client.spots)} plazas`}</Chip> : <Chip tone="idle">Sin plaza</Chip>}
        {client.chargesEnabled ? <Chip tone="ok">Cobros activos</Chip> : <Chip tone="idle">Sin cobros</Chip>}
        {client.bookings > 0 && <Chip tone="ok">{client.bookings === 1 ? '1 reserva' : `${num(client.bookings)} reservas`}</Chip>}
        {isNew && <Chip tone="ok">Nuevo</Chip>}
      </div>
      {next && <p className={cn('mt-1.5 text-[11px] leading-4', next.tone === 'warn' ? 'text-warn' : 'text-ink-3')}>{next.text}</p>}
    </li>
  );
}

// ---------------------------------------------------------------- Anuncios de Meta

const AD_STATE: Record<PlazafyAd['state'], { label: string; tone: Tone | 'info' }> = {
  active: { label: 'Activo', tone: 'ok' },
  review: { label: 'En revisión', tone: 'info' },
  issues: { label: 'Con problemas', tone: 'warn' },
  rejected: { label: 'Rechazado', tone: 'bad' },
};

const ADS_MANAGER = 'https://adsmanager.facebook.com/adsmanager/manage/ads';

const currencyFormat = (currency: string) =>
  new Intl.NumberFormat('es-ES', { ...ALWAYS_GROUP, style: 'currency', currency: currency || 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Quita la fecha del final del nombre («… (dic 2026)»), que ya se ve en la campaña. */
const shortName = (name: string) => name.replace(/\s*\((?:ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)[a-z]*\.?\s+\d{4}\)\s*$/i, '').trim() || name;

/** A dónde lleva el anuncio, contado para personas: la web (con la ruta) o el formulario de Meta. */
function destination(ad: PlazafyAd): { text: string; href: string | null } | null {
  if (!ad.link) return null;
  try {
    const url = new URL(ad.link);
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'fb.me' || host.endsWith('facebook.com')) return { text: 'Formulario de Meta', href: null };
    return { text: `${host}${url.pathname === '/' ? '' : url.pathname}`, href: ad.link };
  } catch {
    return { text: ad.link, href: null };
  }
}

interface AdGroup {
  campaign: string;
  ads: PlazafyAd[];
  today: PlazafyAdsMetrics;
  last7d: PlazafyAdsMetrics;
}

const zero = (): PlazafyAdsMetrics => ({ spend: 0, impressions: 0, clicks: 0, landingPageViews: 0, leads: 0 });
const plus = (a: PlazafyAdsMetrics, b: PlazafyAdsMetrics): PlazafyAdsMetrics => ({
  spend: a.spend + b.spend,
  impressions: a.impressions + b.impressions,
  clicks: a.clicks + b.clicks,
  landingPageViews: a.landingPageViews + b.landingPageViews,
  leads: a.leads + b.leads,
});

/** Anuncios agrupados por campaña; primero la campaña que más ha gastado en la semana. */
function groupByCampaign(ads: PlazafyAd[]): AdGroup[] {
  const groups = new Map<string, AdGroup>();
  for (const ad of ads) {
    const key = ad.campaign ?? 'Sin campaña';
    const group = groups.get(key) ?? { campaign: key, ads: [], today: zero(), last7d: zero() };
    group.ads.push(ad);
    group.today = plus(group.today, ad.today);
    group.last7d = plus(group.last7d, ad.last7d);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.last7d.spend - a.last7d.spend || a.campaign.localeCompare(b.campaign, 'es'));
}

function AdsBlock({ block, clients }: { block: PlazafyBlock<PlazafyAds>; clients: PlazafyClients | null }) {
  const [viewing, setViewing] = useState<string | null>(null);
  if (block.state !== 'ok') return <BlockNotice block={block} missingHint={ADS_HINT} />;

  const a = block.data;
  const money = currencyFormat(a.currency);
  const groups = groupByCampaign(a.ads);
  // El visor recorre los anuncios con imagen en el mismo orden en que se ven.
  const withImage = groups.flatMap((g) => g.ads).filter((ad) => ad.hasImage);
  const viewIndex = viewing ? withImage.findIndex((ad) => ad.id === viewing) : -1;
  return (
    <div className="space-y-4">
      {viewIndex >= 0 && (
        <AdViewer
          ads={withImage}
          index={viewIndex}
          money={money}
          onMove={(i) => setViewing(withImage[i]?.id ?? null)}
          onClose={() => setViewing(null)}
        />
      )}
      <FigureStrip figures={adFigures(a, money)} className="grid-cols-2 sm:grid-cols-4" />

      <AdsVsClients ads={a} clients={clients} />

      {groups.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-5 text-center text-[13px] text-ink-3">No hay ningún anuncio publicado ahora mismo.</p>
      ) : (
        groups.map((g) => (
          <section key={g.campaign} className="min-w-0 rounded-xl border border-line bg-surface" aria-label={g.campaign}>
            <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-3.5 py-2.5 sm:px-4">
              <h3 className="min-w-0 text-sm font-semibold break-words text-ink">{g.campaign}</h3>
              <p className="font-mono text-[11px] text-ink-3 tabular-nums">
                {count(g.ads.length, 'anuncio', 'anuncios')} · 7 días {money.format(g.last7d.spend)}
                {g.last7d.leads ? ` · ${count(g.last7d.leads, 'contacto', 'contactos')}` : ` · ${count(g.last7d.landingPageViews, 'visita', 'visitas')}`}
              </p>
            </header>
            <ul className="grid gap-2 p-2.5 sm:p-3 lg:grid-cols-2">
              {g.ads.map((ad) => (
                <AdItem key={ad.id} ad={ad} money={money} onOpen={() => setViewing(ad.id)} />
              ))}
            </ul>
          </section>
        ))
      )}

      {a.paused > 0 && (
        <p className="text-[12px] text-ink-3">
          {a.paused === 1 ? 'Hay 1 anuncio en pausa' : `Hay ${num(a.paused)} anuncios en pausa`}: no se enseñan aquí, pero su gasto de hoy y de la semana sí cuenta en los totales.
        </p>
      )}
    </div>
  );
}

function AdItem({ ad, money, onOpen }: { ad: PlazafyAd; money: Intl.NumberFormat; onOpen: () => void }) {
  const [imageFailed, setImageFailed] = useState(false);
  const state = AD_STATE[ad.state];
  const w = ad.last7d;
  const silent = ad.state === 'active' && w.impressions === 0 && ad.today.impressions === 0;
  const dest = destination(ad);
  const perVisit = w.landingPageViews ? money.format(w.spend / w.landingPageViews) : null;
  const canOpen = ad.hasImage && !imageFailed;
  return (
    <li
      className={cn('flex min-w-0 gap-3 rounded-lg border border-line bg-bg/60 p-2.5', canOpen && 'cursor-zoom-in transition-colors hover:border-line-strong')}
      onClick={(event) => {
        // Los enlaces de la tarjeta (destino y Meta) siguen funcionando como siempre.
        if (canOpen && !(event.target as HTMLElement).closest('a,button')) onOpen();
      }}
    >
      {canOpen ? (
        <button type="button" onClick={onOpen} className="group relative shrink-0 rounded-md" aria-label={`Ver en grande la imagen de ${ad.name}`}>
          <img
            src={`/api/plazafy/ads/${ad.id}/image`}
            alt=""
            loading="lazy"
            onError={() => setImageFailed(true)}
            className="h-[100px] w-[80px] rounded-md bg-white/[0.04] object-cover"
          />
          <span className="absolute right-1 bottom-1 flex size-5 items-center justify-center rounded bg-black/60 text-white/90 transition-colors group-hover:bg-black/80" aria-hidden>
            <Maximize2 size={11} />
          </span>
        </button>
      ) : (
        <div className="flex h-[100px] w-[80px] shrink-0 items-center justify-center rounded-md border border-dashed border-line text-ink-3" aria-hidden>
          <Megaphone size={18} />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <p className="line-clamp-2 min-w-0 text-[13px] leading-5 font-medium text-ink" title={ad.name}>
            {shortName(ad.name)}
          </p>
          <Chip tone={state.tone} className="shrink-0">
            {state.label}
          </Chip>
        </div>
        {ad.title && (
          <p className="mt-0.5 truncate text-[12px] text-ink-2" title={ad.title}>
            «{ad.title}»
          </p>
        )}
        {ad.adset && (
          <p className="truncate text-[11px] text-ink-3" title={ad.adset}>
            Público: {ad.adset}
          </p>
        )}

        <dl className="mt-2 grid grid-cols-3 gap-1 text-center">
          <div className="rounded-md bg-white/[0.03] px-1 py-1">
            <dt className="text-[10px] text-ink-3">Gasto 7 d</dt>
            <dd className="font-mono text-[12px] text-ink tabular-nums">{money.format(w.spend)}</dd>
          </div>
          <div className="rounded-md bg-white/[0.03] px-1 py-1">
            <dt className="text-[10px] text-ink-3">{w.leads ? 'Contactos 7 d' : 'Visitas 7 d'}</dt>
            <dd className="font-mono text-[12px] text-ink tabular-nums">{num(w.leads || w.landingPageViews)}</dd>
          </div>
          <div className="rounded-md bg-white/[0.03] px-1 py-1">
            <dt className="text-[10px] text-ink-3">Hoy</dt>
            <dd className="font-mono text-[12px] text-ink tabular-nums">{money.format(ad.today.spend)}</dd>
          </div>
        </dl>

        <div className="mt-1.5 flex min-w-0 items-center gap-3 text-[11px] text-ink-3">
          {silent ? <span className="shrink-0">Aún sin mostrarse</span> : perVisit && !w.leads ? <span className="font-mono tabular-nums">{perVisit}/visita</span> : null}
          {dest &&
            (dest.href ? (
              <a href={dest.href} target="_blank" rel="noreferrer" className="min-w-0 truncate hover:text-ink-2" title={dest.href}>
                {dest.text}
              </a>
            ) : (
              <span className="min-w-0 truncate">{dest.text}</span>
            ))}
          <a href={`${ADS_MANAGER}?selected_ad_ids=${encodeURIComponent(ad.id)}`} target="_blank" rel="noreferrer" className="ml-auto inline-flex shrink-0 items-center gap-1 hover:text-ink-2">
            Meta <ExternalLink size={10} aria-hidden />
          </a>
        </div>
      </div>
    </li>
  );
}

/** La imagen del anuncio a pantalla completa, con su texto. Flechas o deslizar para pasar de anuncio. */
function AdViewer({
  ads,
  index,
  money,
  onMove,
  onClose,
}: {
  ads: PlazafyAd[];
  index: number;
  money: Intl.NumberFormat;
  onMove: (index: number) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const touchX = useRef<number | null>(null);
  const [failed, setFailed] = useState(false);
  const ad = ads[index];
  const prev = index > 0 ? index - 1 : null;
  const next = index < ads.length - 1 ? index + 1 : null;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  useEffect(() => setFailed(false), [ad.id]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'ArrowLeft' && prev !== null) onMove(prev);
      if (event.key === 'ArrowRight' && next !== null) onMove(next);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prev, next, onMove]);

  const state = AD_STATE[ad.state];
  const navButton = 'flex size-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 disabled:opacity-0';
  return (
    <dialog
      ref={ref}
      aria-label={`Anuncio ${ad.name}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-black p-0 text-white backdrop:bg-black"
    >
      <div
        className="flex h-full flex-col"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
        onTouchStart={(event) => {
          touchX.current = event.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(event) => {
          const start = touchX.current;
          const end = event.changedTouches[0]?.clientX;
          touchX.current = null;
          if (start === null || end === undefined || Math.abs(end - start) < 50) return;
          if (end < start && next !== null) onMove(next);
          if (end > start && prev !== null) onMove(prev);
        }}
      >
        <header className="flex items-center gap-3 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
          <p className="min-w-0 flex-1 truncate text-[13px] font-medium">{shortName(ad.name)}</p>
          {ads.length > 1 && (
            <span className="shrink-0 font-mono text-[12px] text-white/60 tabular-nums">
              {index + 1} / {ads.length}
            </span>
          )}
          <button type="button" onClick={onClose} className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white/10 hover:bg-white/20" aria-label="Cerrar">
            <X size={18} />
          </button>
        </header>

        <div
          className="relative flex min-h-0 flex-1 items-center justify-center px-3 sm:px-16"
          onClick={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          {failed ? (
            <p className="text-[13px] text-white/60">No se ha podido cargar la imagen.</p>
          ) : (
            <img
              key={ad.id}
              src={`/api/plazafy/ads/${ad.id}/image`}
              alt={ad.title ? `Imagen del anuncio: ${ad.title}` : `Imagen del anuncio ${ad.name}`}
              onError={() => setFailed(true)}
              className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
            />
          )}
          <button type="button" className={cn(navButton, 'absolute left-3 max-sm:hidden')} disabled={prev === null} onClick={() => prev !== null && onMove(prev)} aria-label="Anuncio anterior">
            <ChevronLeft size={20} />
          </button>
          <button type="button" className={cn(navButton, 'absolute right-3 max-sm:hidden')} disabled={next === null} onClick={() => next !== null && onMove(next)} aria-label="Anuncio siguiente">
            <ChevronRight size={20} />
          </button>
        </div>

        <footer className="mx-auto w-full max-w-2xl space-y-1.5 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-white/60">
            <Chip tone={state.tone}>{state.label}</Chip>
            <span className="font-mono tabular-nums">
              7 días: {money.format(ad.last7d.spend)} · {ad.last7d.leads ? count(ad.last7d.leads, 'contacto', 'contactos') : count(ad.last7d.landingPageViews, 'visita', 'visitas')}
            </span>
            <a href={`${ADS_MANAGER}?selected_ad_ids=${encodeURIComponent(ad.id)}`} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 hover:text-white">
              Abrir en Meta <ExternalLink size={11} aria-hidden />
            </a>
          </div>
          {ad.title && <p className="text-[14px] font-semibold">{ad.title}</p>}
          {ad.body && <p className="scrollbar-thin max-h-24 overflow-y-auto text-[13px] leading-relaxed whitespace-pre-line text-white/80">{ad.body}</p>}
        </footer>
      </div>
    </dialog>
  );
}

// ---------------------------------------------------------------- Agentes

/** Las tareas automáticas de Claude para Plazafy: qué hace cada una, cuándo le toca y si va bien. */
function AgentsBlock({ ads, now }: { ads: PlazafyBlock<PlazafyAds> | null; now: number }) {
  return (
    <Panel title="Agentes" subtitle="Trabajan solos y no publican, mandan ni cambian nada sin tu sí.">
      <ul className="grid gap-2 sm:gap-3 lg:grid-cols-2">
        {AGENTS.map((agent) => {
          const status = agentStatus(agent, ads);
          const next = nextRun(agent, now);
          return (
            <li key={agent.key} className="min-w-0 rounded-lg border border-line bg-bg/60 px-3 py-2.5">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <p className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-ink">
                  <Bot size={14} className="shrink-0 text-ink-3" aria-hidden />
                  <span className="truncate">{agent.name}</span>
                </p>
                <Chip tone={status.tone}>
                  <span className={cn('size-1.5 shrink-0 rounded-full', DOT[status.tone])} aria-hidden />
                  {status.label}
                </Chip>
              </div>
              <p className="mt-1 text-[12px] leading-snug text-ink-2">{agent.does}</p>
              {status.detail && <p className={cn('mt-1 text-[11px] leading-4', status.tone === 'warn' ? 'text-warn' : 'text-ink-3')}>{status.detail}</p>}
              <div className="mt-2 flex flex-wrap gap-1">
                <Chip>{agent.when}</Chip>
                {next && <Chip tone="info">Próxima: {next}</Chip>}
                <Chip tone="idle">{agent.tells}</Chip>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-[11px] leading-4 text-ink-3">
        Lo que hace cada uno se ve en la app de Claude, en tus tareas programadas. Cuando alguno tiene algo que contarte, te llega una notificación al móvil.
      </p>
    </Panel>
  );
}

// ---------------------------------------------------------------- Piezas comunes

function Panel({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface p-3.5 sm:p-4" aria-label={title}>
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          {subtitle && <p className="mt-0.5 text-[12px] text-ink-3">{subtitle}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

interface Figure {
  label: string;
  value: React.ReactNode;
  tone?: Tone;
  hint?: React.ReactNode;
}

function FigureCell({ f, size }: { f: Figure; size: 'lg' | 'md' }) {
  return (
    <>
      <p className="truncate text-[11px] text-ink-3">{f.label}</p>
      <p className={cn('mt-0.5 truncate font-mono font-semibold tabular-nums', size === 'lg' ? 'text-xl' : 'text-lg', f.tone === 'ok' ? 'text-ok' : 'text-ink')}>{f.value}</p>
      {f.hint && <p className="truncate text-[11px] text-ink-3">{f.hint}</p>}
    </>
  );
}

/** Una sola caja con las cifras en celdas; arriba de cada pestaña. */
function FigureStrip({ figures, className }: { figures: Figure[]; className: string }) {
  return (
    <div className={cn('grid gap-px overflow-hidden rounded-xl border border-line bg-line', className)}>
      {figures.map((f) => (
        <div key={f.label} className="min-w-0 bg-surface px-3.5 py-2.5">
          <FigureCell f={f} size="lg" />
        </div>
      ))}
    </div>
  );
}

/** Cifras sin caja, para dentro de un panel. */
function Figures({ figures }: { figures: Figure[] }) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
      {figures.map((f) => (
        <div key={f.label} className="min-w-0">
          <FigureCell f={f} size="md" />
        </div>
      ))}
    </div>
  );
}

/** Configuración a medias: gris y discreto, nunca en rojo. */
function SetupBox({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-line-strong bg-surface px-4 py-4 text-[13px] leading-relaxed">
      <p className="flex items-start gap-2 font-medium break-words text-ink-2">
        <Settings2 size={15} className="mt-0.5 shrink-0" aria-hidden />
        <span className="min-w-0">{title}</span>
      </p>
      <p className="mt-1.5 pl-[23px] break-words text-ink-3">{children}</p>
    </div>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <div role="alert" className="flex gap-2 rounded-lg border border-bad/25 bg-bad/10 px-3 py-2.5 text-[13px] leading-relaxed text-bad">
      <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}

function WarnBox({ message }: { message: string }) {
  return (
    <div className="flex gap-2 rounded-lg border border-warn/25 bg-warn/10 px-3 py-2 text-[12px] leading-relaxed text-warn">
      <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}
