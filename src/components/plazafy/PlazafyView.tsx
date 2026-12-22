import { AlertTriangle, ChevronRight, ExternalLink, Megaphone, RefreshCw, Settings2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { PlazafyAd, PlazafyAds, PlazafyBlock, PlazafyClientUser, PlazafyClients } from '../../../shared/plazafy';
import type { Monitor } from '../../../shared/types';
import { api } from '../../api';
import { formatPercent, timeAgo } from '../../lib/format';
import { usePolling } from '../../lib/hooks';
import { MONITOR_META, type Tone } from '../../lib/status';
import { cn } from '../../lib/utils';
import { Button, Spinner, useToast } from '../ui';
import { SiteName, uptimeTone } from '../webs/WebsView';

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

export function PlazafyView({ now, monitors, onOpenWeb }: { now: number; monitors: Monitor[] | null; onOpenWeb: (id: number) => void }) {
  const query = usePolling(() => api.plazafy(), POLL_MS);
  const [refreshing, setRefreshing] = useState(false);
  const toast = useToast();
  const block = query.data?.clients ?? null;
  const updatedAt = block && block.state !== 'unconfigured' ? block.checkedAt : null;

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
              <span className="sr-only"> · Clientes</span>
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
            ) : block ? (
              'Sin datos todavía'
            ) : (
              'Consultando…'
            )}
          </p>
        </header>

        {block && query.error && (
          <WarnBox message={`No se ha podido actualizar (${query.error}). Se ven los últimos datos.`} />
        )}

        <StatusPanel monitors={monitors} block={block} onOpenWeb={onOpenWeb} />

        {!block ? query.error ? <ErrorBox message={query.error} /> : <Spinner label="Consultando Plazafy" /> : <ClientsBlock block={block} now={now} />}

        {query.data?.ads && <AdsBlock block={query.data.ads} clients={block?.state === 'ok' ? block.data : null} />}
      </div>
    </div>
  );
}

function ClientsBlock({ block, now }: { block: PlazafyBlock<PlazafyClients>; now: number }) {
  if (block.state === 'unconfigured') {
    return (
      <SetupBox title={`Sin configurar · ${block.missing.length === 1 ? 'falta' : 'faltan'} ${block.missing.join(' y ')}`}>
        Añádela en el stack del panel en Portainer, con la misma clave que tenga Plazafy.
      </SetupBox>
    );
  }
  if (block.state === 'setup') return <SetupBox title="Aún sin datos de Plazafy">{block.message}</SetupBox>;
  if (block.state === 'error') return <ErrorBox message={block.error} />;

  const c = block.data;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        <Stat label="Usuarios" value={num(c.users)} />
        <Stat label="Nuevos 7 días" value={num(c.new7d)} tone={c.new7d ? 'ok' : undefined} />
        <Stat label="Nuevos 30 días" value={num(c.new30d)} />
        <Stat label="Plazas" value={num(c.spots)} hint={c.visibleSpots !== null ? count(c.visibleSpots, 'visible', 'visibles') : undefined} />
        <Stat label="Reservas" value={num(c.bookings)} hint={c.confirmedBookings !== null ? count(c.confirmedBookings, 'confirmada', 'confirmadas') : undefined} />
        <Stat label="Ingresos" value={euros(c.revenue)} />
      </div>

      <div className="grid items-start gap-3 sm:gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Panel
          title="Embudo"
          subtitle={c.funnel.mailchimp ? 'De los que dejaron sus datos en el formulario de Meta' : 'De todos los clientes registrados'}
        >
          <Funnel funnel={c.funnel} />
          {c.funnel.metaNote && (
            <div className="mt-3">
              <WarnBox message={c.funnel.metaNote} />
            </div>
          )}
        </Panel>

        <Panel title="Últimos registrados" subtitle={c.recent.length ? `Los ${c.recent.length} más recientes` : undefined}>
          {c.progress && (
            <div className="mb-3 flex flex-wrap gap-1.5" aria-label="Cómo van los clientes">
              <Chip tone={c.progress.today ? 'ok' : 'idle'}>Hoy: {num(c.progress.today)}</Chip>
              <Chip tone={c.progress.withoutSpot ? 'warn' : 'idle'}>Sin plaza: {num(c.progress.withoutSpot)}</Chip>
              <Chip tone={c.progress.withoutCharges ? 'warn' : 'idle'}>Plaza sin cobros: {num(c.progress.withoutCharges)}</Chip>
            </div>
          )}
          {c.recent.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-4 py-5 text-center text-[13px] text-ink-3">Todavía no hay clientes registrados.</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {c.recent.map((client, i) => (
                <ClientItem key={`${client.email ?? client.name}-${i}`} client={client} now={now} />
              ))}
            </ul>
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
function StatusPanel({
  monitors,
  block,
  onOpenWeb,
}: {
  monitors: Monitor[] | null;
  block: PlazafyBlock<PlazafyClients> | null;
  onOpenWeb: (id: number) => void;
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

  const data: { tone: Tone; label: string; detail: string | null } = !block
    ? { tone: 'idle', label: 'Comprobando', detail: null }
    : block.state === 'ok'
      ? { tone: 'ok', label: 'Responde', detail: null }
      : block.state === 'error'
        ? { tone: 'bad', label: 'No responde', detail: block.error }
        : { tone: 'idle', label: 'Sin configurar', detail: null };

  const down = webs.filter((m) => m.status === 'down').length + (data.tone === 'bad' ? 1 : 0);
  const warn = webs.filter((m) => m.status === 'warning').length;
  const summary =
    monitors === null ? (
      <span className="text-ink-3">Comprobando…</span>
    ) : down ? (
      <span className="font-medium text-bad">{down === 1 ? '1 caída' : `${down} caídas`}</span>
    ) : warn ? (
      <span className="font-medium text-warn">{warn === 1 ? '1 con fallos puntuales' : `${warn} con fallos puntuales`}</span>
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
        <li className="border-t border-line/60 first:border-t-0">
          <div className="flex items-center gap-2.5 px-3.5 py-2 sm:px-4">
            <span className={cn('size-2 shrink-0 rounded-full', DOT[data.tone])} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] leading-5 text-ink">Datos de clientes</span>
              <span className={cn('block text-[11px] leading-4 break-words', data.tone === 'bad' ? 'font-medium text-bad' : 'text-ink-3')}>
                {data.detail ? `${data.label} · ${data.detail}` : data.label}
              </span>
            </span>
          </div>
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

function AdsBlock({ block, clients }: { block: PlazafyBlock<PlazafyAds>; clients: PlazafyClients | null }) {
  if (block.state === 'unconfigured') {
    return (
      <Panel title="Anuncios publicados">
        <SetupBox title="Sin configurar · falta META_ADS_TOKEN">
          En el Business Manager de Meta, crea un usuario del sistema con acceso de solo lectura a la cuenta de anuncios de Plazafy, genera su
          token con el permiso ads_read y ponlo como META_ADS_TOKEN en el stack del panel en Portainer.
        </SetupBox>
      </Panel>
    );
  }
  if (block.state === 'setup') {
    return (
      <Panel title="Anuncios publicados">
        <SetupBox title="Aún sin datos de Meta">{block.message}</SetupBox>
      </Panel>
    );
  }
  if (block.state === 'error') {
    return (
      <Panel title="Anuncios publicados">
        <ErrorBox message={block.error} />
      </Panel>
    );
  }

  const a = block.data;
  const money = new Intl.NumberFormat('es-ES', { style: 'currency', currency: a.currency || 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const visits7d = a.totals.last7d.landingPageViews;
  const registered7d = clients?.new7d ?? null;
  const perRegistration = registered7d && visits7d ? Math.round(visits7d / registered7d) : null;
  const subtitle = [`${a.ads.length === 1 ? '1 publicado' : `${num(a.ads.length)} publicados`}`, a.paused ? `${num(a.paused)} en pausa` : null].filter(Boolean).join(' · ');

  return (
    <Panel title="Anuncios publicados" subtitle={subtitle}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Gasto hoy" value={money.format(a.totals.today.spend)} />
        <Stat label="Visitas hoy" value={num(a.totals.today.landingPageViews)} hint={a.totals.today.leads ? count(a.totals.today.leads, 'contacto', 'contactos') : undefined} />
        <Stat label="Gasto 7 días" value={money.format(a.totals.last7d.spend)} />
        <Stat
          label="Visitas 7 días"
          value={num(visits7d)}
          hint={a.totals.last7d.leads ? count(a.totals.last7d.leads, 'contacto', 'contactos') : visits7d ? `${money.format(a.totals.last7d.spend / visits7d)}/visita` : undefined}
        />
      </div>

      {registered7d !== null && (
        <p className="mt-3 rounded-lg border border-line bg-bg/60 px-3 py-2 text-[12px] leading-relaxed text-ink-2">
          En 7 días: <span className="font-mono text-ink">{num(visits7d)}</span> visitas a la web desde los anuncios y{' '}
          <span className="font-mono text-ink">{num(registered7d)}</span> {registered7d === 1 ? 'registrado' : 'registrados'} en Plazafy
          {perRegistration ? <span className="text-ink-3"> (uno por cada {num(perRegistration)} visitas)</span> : null}.
          <span className="block text-ink-3">Los registros cuentan todas las altas, vengan o no de un anuncio.</span>
        </p>
      )}

      {a.ads.length === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-line px-4 py-5 text-center text-[13px] text-ink-3">No hay ningún anuncio publicado ahora mismo.</p>
      ) : (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {a.ads.map((ad) => (
            <AdItem key={ad.id} ad={ad} money={money} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function AdItem({ ad, money }: { ad: PlazafyAd; money: Intl.NumberFormat }) {
  const [imageFailed, setImageFailed] = useState(false);
  const state = AD_STATE[ad.state];
  const w = ad.last7d;
  const silent = ad.state === 'active' && w.impressions === 0 && ad.today.impressions === 0;
  const where = [ad.adset, ad.campaign].filter(Boolean).join(' · ');
  const link = ad.link ? ad.link.replace(/^https?:\/\//, '') : null;
  return (
    <li className="flex min-w-0 gap-3 rounded-lg border border-line bg-bg/60 p-2.5">
      {ad.hasImage && !imageFailed ? (
        <img
          src={`/api/plazafy/ads/${ad.id}/image`}
          alt={`Imagen del anuncio ${ad.name}`}
          loading="lazy"
          onError={() => setImageFailed(true)}
          className="h-[100px] w-[80px] shrink-0 rounded-md bg-white/[0.04] object-cover"
        />
      ) : (
        <div className="flex h-[100px] w-[80px] shrink-0 items-center justify-center rounded-md border border-dashed border-line text-ink-3" aria-hidden>
          <Megaphone size={18} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <p className="min-w-0 text-[13px] leading-5 font-medium break-words text-ink">{ad.name}</p>
          <Chip tone={state.tone} className="shrink-0">
            {state.label}
          </Chip>
        </div>
        {where && <p className="truncate text-[11px] text-ink-3" title={where}>{where}</p>}
        {ad.title && <p className="mt-0.5 truncate text-[12px] text-ink-2" title={ad.title}>«{ad.title}»</p>}
        <div className="mt-1.5 space-y-0.5 font-mono text-[11px] text-ink-2 tabular-nums">
          <p>
            <span className="text-ink-3">Hoy</span> {money.format(ad.today.spend)} · {count(ad.today.landingPageViews, 'visita', 'visitas')}
            {ad.today.leads ? ` · ${count(ad.today.leads, 'contacto', 'contactos')}` : ''}
          </p>
          <p>
            <span className="text-ink-3">7 días</span> {money.format(w.spend)} · {count(w.landingPageViews, 'visita', 'visitas')}
            {w.leads ? ` · ${count(w.leads, 'contacto', 'contactos')}` : w.landingPageViews ? ` · ${money.format(w.spend / w.landingPageViews)}/visita` : ''}
          </p>
        </div>
        {silent && <p className="mt-1 text-[11px] text-ink-3">Aprobado, aún sin mostrarse.</p>}
        <div className="mt-1 flex min-w-0 items-center gap-3 text-[11px]">
          {link && (
            <a href={ad.link!} target="_blank" rel="noreferrer" className="min-w-0 truncate text-ink-3 hover:text-ink-2" title={ad.link!}>
              {link}
            </a>
          )}
          <a
            href={`${ADS_MANAGER}?selected_ad_ids=${encodeURIComponent(ad.id)}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-1 text-ink-3 hover:text-ink-2"
          >
            Meta <ExternalLink size={10} aria-hidden />
          </a>
        </div>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- Piezas comunes

function Panel({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface p-3.5 sm:p-4" aria-label={title}>
      <header className="mb-3">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        {subtitle && <p className="mt-0.5 text-[12px] text-ink-3">{subtitle}</p>}
      </header>
      {children}
    </section>
  );
}

function Stat({ label, value, tone, hint }: { label: string; value: React.ReactNode; tone?: Tone; hint?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface px-3 py-2.5 sm:px-3.5 sm:py-3">
      <p className="label-caps truncate">{label}</p>
      <p className={cn('mt-1 truncate font-mono text-lg font-semibold tabular-nums sm:text-xl', tone === 'ok' ? 'text-ok' : 'text-ink')}>{value}</p>
      {hint && <p className="mt-0.5 truncate text-[11px] text-ink-3">{hint}</p>}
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
