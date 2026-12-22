import { AlertTriangle, ExternalLink, Megaphone, RefreshCw, Settings2 } from 'lucide-react';
import { useState } from 'react';
import type { PlazafyBlock, PlazafyClientUser, PlazafyClients } from '../../../shared/plazafy';
import { api } from '../../api';
import { formatPercent, timeAgo } from '../../lib/format';
import { usePolling } from '../../lib/hooks';
import type { Tone } from '../../lib/status';
import { cn } from '../../lib/utils';
import { Button, Spinner, useToast } from '../ui';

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

const shortDay = (timestamp: number) => new Date(timestamp).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });

// ---------------------------------------------------------------- Vista

export function PlazafyView({ now }: { now: number }) {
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

        {!block ? query.error ? <ErrorBox message={query.error} /> : <Spinner label="Consultando Plazafy" /> : <ClientsBlock block={block} now={now} />}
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
        <Stat label="Plazas" value={num(c.spots)} hint={c.visibleSpots !== null ? `${num(c.visibleSpots)} visibles` : undefined} />
        <Stat label="Reservas" value={num(c.bookings)} hint={c.confirmedBookings !== null ? `${num(c.confirmedBookings)} confirmadas` : undefined} />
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

      <p className="text-[11px] leading-relaxed text-ink-3">
        {excludedNote(c.internalExcluded, c.testExcluded)}
        {c.generatedAt && `Resumen generado por Plazafy a las ${clock(c.generatedAt)}.`}
      </p>
      {block.warnings?.map((w) => <WarnBox key={w} message={w} />)}
    </div>
  );
}

/** «Sin contar 3 cuentas internas (admin y Plazafy Demo) y 3 tuyas o de prueba. » */
function excludedNote(internal: number | null, tests: number): string {
  const parts: string[] = [];
  if (internal) parts.push(`${internal === 1 ? '1 cuenta interna' : `${num(internal)} cuentas internas`} (admin y Plazafy Demo)`);
  if (tests) parts.push(`${tests === 1 ? '1 cuenta tuya o de prueba' : `${num(tests)} cuentas tuyas o de prueba`}`);
  return parts.length ? `Sin contar ${parts.join(' y ')}. ` : '';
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

function ClientItem({ client, now }: { client: PlazafyClientUser; now: number }) {
  return (
    <li className="min-w-0 rounded-lg border border-line bg-bg/60 px-3 py-2.5">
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
