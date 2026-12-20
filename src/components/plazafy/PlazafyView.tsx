import { AlertTriangle, CircleParking, ExternalLink, Globe, ListTodo, Mail, Megaphone, MessageCircle, Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  PlazafyAds,
  PlazafyAdsCampaign,
  PlazafyAdsMetrics,
  PlazafyAgent,
  PlazafyBlock,
  PlazafyMailchimp,
  PlazafySummary,
  PlazafyTask,
  PlazafyUrlCheck,
  PlazafyWeb,
} from '../../../shared/plazafy';
import { api } from '../../api';
import { formatMs, formatNumber, formatPercent, timeAgo } from '../../lib/format';
import { usePolling, useStoredState } from '../../lib/hooks';
import type { Tone } from '../../lib/status';
import { cn } from '../../lib/utils';
import { Button, IconButton, Segmented, Spinner, StatusBadge, StatusDot, inputClass, useConfirm, useToast } from '../ui';

/** El servidor guarda los datos unos minutos: pedirlos más a menudo no trae nada nuevo. */
const POLL_MS = 2 * 60_000;

export function PlazafyView({ now }: { now: number }) {
  const query = usePolling(() => api.plazafy(), POLL_MS);
  const [refreshing, setRefreshing] = useState(false);
  const toast = useToast();
  const data = query.data;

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

  const setTasks = (tasks: PlazafyTask[]) => query.setData((current: PlazafySummary | null) => (current ? { ...current, tasks } : current));

  return (
    <div className="scrollbar-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-[1480px] space-y-4 px-3 py-4 sm:px-4 md:px-8 md:py-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight text-ink">
              <CircleParking size={20} className="text-accent" aria-hidden />
              Plazafy
              <a
                href="https://plazafy.es"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-normal text-ink-3 transition-colors hover:bg-white/[0.06] hover:text-ink"
              >
                plazafy.es <ExternalLink size={11} aria-hidden />
              </a>
            </h2>
            <p className="mt-0.5 text-[13px] text-ink-3">
              Los datos los pide el servidor del panel y los guarda {data?.cacheMinutes ?? 10} min. Solo cifras: ningún dato de los contactos.
            </p>
          </div>
          <Button size="sm" icon={<RefreshCw size={14} aria-hidden />} loading={refreshing} onClick={refresh}>
            Actualizar
          </Button>
        </div>

        {!data ? (
          query.error ? (
            <ErrorBox message={query.error} />
          ) : (
            <Spinner label="Consultando Plazafy" />
          )
        ) : (
          <div className="grid gap-4 lg:grid-cols-12">
            <WebCard block={data.web} now={now} className="lg:col-span-4" />
            <AgentCard block={data.agent} now={now} className="lg:col-span-4" />
            <TasksCard tasks={data.tasks} onTasks={setTasks} className="lg:col-span-4 lg:row-span-2 lg:self-start" />
            <AdsCard block={data.ads} now={now} className="lg:col-span-8" />
            <MailchimpCard block={data.mailchimp} now={now} className="lg:col-span-12" />
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Piezas comunes

function Card({
  icon,
  title,
  badge,
  checkedAt,
  now,
  className,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  badge?: React.ReactNode;
  checkedAt?: number | null;
  now?: number;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn('flex min-w-0 flex-col rounded-xl border border-line bg-surface p-4', className)} aria-label={title}>
      <header className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="text-ink-3">{icon}</span>
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        {badge}
        {checkedAt ? (
          <span className="ml-auto font-mono text-[10px] tracking-wider text-ink-3 uppercase" title={new Date(checkedAt).toLocaleString('es-ES')}>
            {timeAgo(checkedAt, now)}
          </span>
        ) : null}
      </header>
      <div className="min-w-0 flex-1">{children}</div>
    </section>
  );
}

const checkedAtOf = (block: PlazafyBlock<unknown>) => (block.state === 'unconfigured' ? null : block.checkedAt);

/** Pinta el bloque si tiene datos; si no, «Sin configurar» o el error. */
function BlockBody<T>({ block, children }: { block: PlazafyBlock<T>; children: (data: T, warnings: string[]) => React.ReactNode }) {
  if (block.state === 'unconfigured') return <Unconfigured missing={block.missing} />;
  if (block.state === 'error') return <ErrorBox message={block.error} />;
  return <>{children(block.data, block.warnings ?? [])}</>;
}

function blockBadge(block: PlazafyBlock<unknown>, okBadge: () => React.ReactNode) {
  if (block.state === 'unconfigured') return <StatusBadge tone="idle" label="Sin configurar" />;
  if (block.state === 'error') return <StatusBadge tone="bad" label="Error" />;
  return okBadge();
}

function Unconfigured({ missing, compact = false }: { missing: string[]; compact?: boolean }) {
  return (
    <div className={cn('rounded-lg border border-dashed border-line text-[13px] text-ink-3', compact ? 'px-3 py-2.5' : 'px-4 py-5')}>
      <p className="flex items-center gap-2 font-medium text-ink-2">
        <Settings2 size={14} aria-hidden /> Sin configurar
      </p>
      <p className="mt-1.5 leading-relaxed">
        {missing.length === 1 ? 'Falta la variable ' : 'Faltan las variables '}
        {missing.map((name, i) => (
          <span key={name}>
            {i > 0 && (i === missing.length - 1 ? ' y ' : ', ')}
            <code className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-ink">{name}</code>
          </span>
        ))}{' '}
        en el stack del panel en Portainer.
      </p>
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

function Warnings({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="mt-3 space-y-1.5">
      {items.map((w) => (
        <li key={w} className="flex gap-2 rounded-lg border border-warn/25 bg-warn/10 px-3 py-2 text-[12px] leading-relaxed text-warn">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{w}</span>
        </li>
      ))}
    </ul>
  );
}

function Stat({ label, value, tone, hint }: { label: string; value: React.ReactNode; tone?: Tone; hint?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-bg/60 px-3 py-2.5">
      <p className="label-caps truncate">{label}</p>
      <p
        className={cn(
          'mt-1 truncate font-mono text-lg font-semibold tabular-nums',
          tone === 'warn' ? 'text-warn' : tone === 'bad' ? 'text-bad' : tone === 'ok' ? 'text-ok' : 'text-ink',
        )}
      >
        {value}
      </p>
      {hint && <p className="mt-0.5 truncate text-[11px] text-ink-3">{hint}</p>}
    </div>
  );
}

function CheckRow({ check }: { check: PlazafyUrlCheck }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <StatusDot tone={check.ok ? 'ok' : 'bad'} pulse={!check.ok} />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink">{check.label}</p>
        <a href={check.url} target="_blank" rel="noreferrer" className="block truncate font-mono text-[11px] text-ink-3 hover:text-ink-2">
          {check.url.replace(/^https?:\/\//, '')}
        </a>
        {check.finalUrl && <p className="truncate text-[11px] text-ink-3">→ {check.finalUrl.replace(/^https?:\/\//, '')}</p>}
        {check.error && <p className="text-[11px] text-bad">{check.error}</p>}
      </div>
      <div className="shrink-0 text-right font-mono text-[12px] tabular-nums">
        <p className={check.ok ? 'text-ok' : 'text-bad'}>{check.status ?? '—'}</p>
        <p className="text-ink-3">{formatMs(check.latencyMs)}</p>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- Web

function WebCard({ block, now, className }: { block: PlazafyBlock<PlazafyWeb>; now: number; className?: string }) {
  return (
    <Card
      icon={<Globe size={16} aria-hidden />}
      title="Web"
      className={className}
      now={now}
      checkedAt={checkedAtOf(block)}
      badge={blockBadge(block, () => {
        const failing = block.state === 'ok' ? block.data.checks.filter((c) => !c.ok).length : 0;
        return failing ? <StatusBadge tone="bad" label={failing === 1 ? '1 con fallos' : `${failing} con fallos`} /> : <StatusBadge tone="ok" label="Operativa" />;
      })}
    >
      <BlockBody block={block}>
        {(web) => (
          <ul className="divide-y divide-line">
            {web.checks.map((check) => (
              <CheckRow key={check.url} check={check} />
            ))}
          </ul>
        )}
      </BlockBody>
    </Card>
  );
}

// ---------------------------------------------------------------- Agente de WhatsApp

const QUALITY: Record<string, { label: string; tone: Tone }> = {
  GREEN: { label: 'Alta', tone: 'ok' },
  YELLOW: { label: 'Media', tone: 'warn' },
  RED: { label: 'Baja', tone: 'bad' },
};

const PHONE_STATUS: Record<string, { label: string; tone: Tone }> = {
  CONNECTED: { label: 'Conectado', tone: 'ok' },
  PENDING: { label: 'Pendiente', tone: 'warn' },
  FLAGGED: { label: 'Marcado por Meta', tone: 'warn' },
  RESTRICTED: { label: 'Restringido', tone: 'bad' },
  RATE_LIMITED: { label: 'Limitado', tone: 'warn' },
  DISCONNECTED: { label: 'Desconectado', tone: 'bad' },
  BANNED: { label: 'Bloqueado', tone: 'bad' },
  DELETED: { label: 'Eliminado', tone: 'bad' },
};

function agentBadge(agent: PlazafyAgent) {
  if (!agent.health.ok) return <StatusBadge tone="bad" label="Caído" />;
  const admin = agent.admin;
  if (admin?.phoneError || admin?.leadsError) return <StatusBadge tone="warn" label="Con avisos" />;
  if (admin?.phone?.isTestNumber) return <StatusBadge tone="warn" label="Número de prueba" />;
  if (admin?.leads?.needYou) return <StatusBadge tone="warn" label={`${admin.leads.needYou} te necesitan`} />;
  return <StatusBadge tone="ok" label="Operativo" />;
}

function AgentCard({ block, now, className }: { block: PlazafyBlock<PlazafyAgent>; now: number; className?: string }) {
  return (
    <Card
      icon={<MessageCircle size={16} aria-hidden />}
      title="Agente de WhatsApp"
      className={className}
      now={now}
      checkedAt={checkedAtOf(block)}
      badge={blockBadge(block, () => (block.state === 'ok' ? agentBadge(block.data) : null))}
    >
      <BlockBody block={block}>
        {(agent) => (
          <div className="space-y-3">
            <ul className="divide-y divide-line">
              <CheckRow check={{ ...agent.health, label: 'Servicio' }} />
            </ul>

            {!agent.admin ? (
              <Unconfigured missing={agent.adminMissing} compact />
            ) : (
              <>
                <div className="space-y-2">
                  <p className="label-caps">Número</p>
                  {agent.admin.phoneError ? (
                    <ErrorBox message={agent.admin.phoneError} />
                  ) : agent.admin.phone ? (
                    <>
                      {agent.admin.phone.isTestNumber && (
                        <div className="flex items-center gap-2 rounded-lg border border-warn/25 bg-warn/10 px-3 py-2 text-[12px] font-medium text-warn">
                          <AlertTriangle size={13} aria-hidden /> Número de prueba de Meta
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        <span className="font-mono text-[15px] font-semibold text-ink">{agent.admin.phone.number ?? '—'}</span>
                        {agent.admin.phone.verifiedName && <span className="text-[13px] text-ink-2">{agent.admin.phone.verifiedName}</span>}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {agent.admin.phone.status && (
                          <StatusBadge
                            tone={PHONE_STATUS[agent.admin.phone.status]?.tone ?? 'idle'}
                            label={PHONE_STATUS[agent.admin.phone.status]?.label ?? agent.admin.phone.status}
                          />
                        )}
                        <StatusBadge
                          tone={QUALITY[agent.admin.phone.qualityRating ?? '']?.tone ?? 'idle'}
                          label={`Calidad: ${QUALITY[agent.admin.phone.qualityRating ?? '']?.label ?? 'sin valorar'}`}
                        />
                        {agent.admin.phone.registered === false && <StatusBadge tone="warn" label="Sin registrar en la API" />}
                      </div>
                    </>
                  ) : null}
                </div>

                <div className="space-y-2">
                  <p className="label-caps">Conversaciones</p>
                  {agent.admin.leadsError ? (
                    <ErrorBox message={agent.admin.leadsError} />
                  ) : agent.admin.leads ? (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <Stat label="Total" value={formatNumber(agent.admin.leads.total)} />
                        <Stat
                          label="Te necesitan"
                          value={formatNumber(agent.admin.leads.needYou)}
                          tone={agent.admin.leads.needYou > 0 ? 'warn' : undefined}
                        />
                        <Stat label="Bienvenida en cola" value={formatNumber(agent.admin.leads.welcomeQueued)} />
                        <Stat label="Bot en pausa" value={formatNumber(agent.admin.leads.paused)} />
                      </div>
                      {agent.admin.leads.byState.length > 0 && (
                        <ul className="flex flex-wrap gap-1.5">
                          {agent.admin.leads.byState.map((s) => (
                            <li key={s.state} className="rounded-full border border-line bg-bg/60 px-2 py-0.5 text-[11px] text-ink-2">
                              {s.label} <span className="font-mono text-ink">{formatNumber(s.count)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  ) : null}
                </div>

                <p className="text-[12px] text-ink-3">
                  Avisos por correo del agente:{' '}
                  {agent.admin.emailAlertsError ? (
                    <span className="text-bad">no se ha podido saber</span>
                  ) : agent.admin.emailAlerts ? (
                    <span className="text-ok">activados</span>
                  ) : (
                    <span className="text-warn">sin configurar</span>
                  )}
                </p>
              </>
            )}
          </div>
        )}
      </BlockBody>
    </Card>
  );
}

// ---------------------------------------------------------------- Meta Ads

const CAMPAIGN_STATUS: Record<string, { label: string; tone: Tone }> = {
  ACTIVE: { label: 'Activa', tone: 'ok' },
  PAUSED: { label: 'En pausa', tone: 'idle' },
  CAMPAIGN_PAUSED: { label: 'En pausa', tone: 'idle' },
  ADSET_PAUSED: { label: 'Conjunto en pausa', tone: 'idle' },
  IN_PROCESS: { label: 'Procesando', tone: 'idle' },
  WITH_ISSUES: { label: 'Con problemas', tone: 'bad' },
  PENDING_REVIEW: { label: 'En revisión', tone: 'warn' },
  PREAPPROVED: { label: 'Preaprobada', tone: 'warn' },
  DISAPPROVED: { label: 'Rechazada', tone: 'bad' },
  PENDING_BILLING_INFO: { label: 'Falta facturación', tone: 'bad' },
  ARCHIVED: { label: 'Archivada', tone: 'idle' },
  DELETED: { label: 'Eliminada', tone: 'idle' },
};

function money(value: number | null, currency: string): string {
  if (value === null) return '—';
  try {
    return new Intl.NumberFormat('es-ES', { style: 'currency', currency, maximumFractionDigits: 2 }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

type AdsPeriod = 'last7d' | 'today';

function AdsCard({ block, now, className }: { block: PlazafyBlock<PlazafyAds>; now: number; className?: string }) {
  const [period, setPeriod] = useStoredState<AdsPeriod>('plazafy:anuncios-periodo', 'last7d');
  return (
    <Card
      icon={<Megaphone size={16} aria-hidden />}
      title="Anuncios de Meta"
      className={className}
      now={now}
      checkedAt={checkedAtOf(block)}
      badge={blockBadge(block, () => {
        const active = block.state === 'ok' ? block.data.campaigns.filter((c) => c.effectiveStatus === 'ACTIVE').length : 0;
        return <StatusBadge tone={active ? 'ok' : 'idle'} label={active === 1 ? '1 activa' : `${active} activas`} />;
      })}
    >
      <BlockBody block={block}>
        {(ads, warnings) => <AdsBody ads={ads} warnings={warnings} period={period} onPeriod={setPeriod} />}
      </BlockBody>
    </Card>
  );
}

function AdsBody({ ads, warnings, period, onPeriod }: { ads: PlazafyAds; warnings: string[]; period: AdsPeriod; onPeriod: (p: AdsPeriod) => void }) {
  const week = ads.totals.last7d;
  const today = ads.totals.today;
  const totals = ads.totals[period];
  const showRegistrations = week.registrations > 0 || today.registrations > 0;
  // Las campañas sin gasto ni actividad en la semana y sin estar activas solo hacen bulto.
  const rows = useMemo(
    () => ads.campaigns.filter((c) => c.effectiveStatus === 'ACTIVE' || c.last7d.spend > 0 || c.today.spend > 0 || c.last7d.impressions > 0),
    [ads.campaigns],
  );
  const hidden = ads.campaigns.length - rows.length;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        <Stat label="Gastado en 7 días" value={money(week.spend, ads.currency)} />
        <Stat label="Gastado hoy" value={money(today.spend, ads.currency)} />
        <Stat label="Leads en 7 días" value={formatNumber(week.leads)} hint={`Hoy: ${formatNumber(today.leads)}`} />
        <Stat label="Coste por lead" value={week.leads ? money(week.spend / week.leads, ads.currency) : '—'} hint="Últimos 7 días" />
        <Stat label="Visitas en 7 días" value={formatNumber(week.landingPageViews)} hint={`Hoy: ${formatNumber(today.landingPageViews)}`} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12px] text-ink-3">
          {ads.accountName ? `${ads.accountName} · ` : ''}
          <span className="font-mono">{ads.account}</span>
        </p>
        <Segmented
          label="Periodo"
          value={period}
          onChange={onPeriod}
          options={[
            { value: 'last7d', label: '7 días', title: 'Los 7 días anteriores a hoy, como en el Administrador de anuncios' },
            { value: 'today', label: 'Hoy' },
          ]}
        />
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-[13px] text-ink-3">No hay campañas activas ni con gasto esta semana.</p>
      ) : (
        <div className="scrollbar-thin -mx-4 overflow-x-auto px-4">
          <table className="w-full min-w-[720px] text-left text-[13px]">
            <thead>
              <tr className="border-b border-line text-ink-3">
                <th scope="col" className="label-caps py-2 pr-3 font-normal">Campaña</th>
                <th scope="col" className="label-caps py-2 pr-3 text-right font-normal">Presup./día</th>
                <th scope="col" className="label-caps py-2 pr-3 text-right font-normal">Gasto</th>
                <th scope="col" className="label-caps py-2 pr-3 text-right font-normal">Impresiones</th>
                <th scope="col" className="label-caps py-2 pr-3 text-right font-normal" title="Clics en el enlace">Clics</th>
                <th scope="col" className="label-caps py-2 pr-3 text-right font-normal" title="Visitas a la página de destino">Visitas</th>
                <th scope="col" className="label-caps py-2 pr-3 text-right font-normal">Leads</th>
                {showRegistrations && (
                  <th scope="col" className="label-caps py-2 text-right font-normal" title="Registros (píxel CompleteRegistration)">Registros</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((c) => (
                <CampaignRow key={c.id} campaign={c} metrics={c[period]} currency={ads.currency} showRegistrations={showRegistrations} />
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line-strong font-mono tabular-nums text-ink">
                <th scope="row" className="py-2 pr-3 text-left font-sans text-[12px] font-semibold">Total {period === 'today' ? 'hoy' : '7 días'}</th>
                <td className="py-2 pr-3 text-right text-ink-3">
                  {money(rows.filter((c) => ACTIVE_LIKE.has(c.effectiveStatus)).reduce((s, c) => s + (c.dailyBudget ?? 0), 0), ads.currency)}
                </td>
                <td className="py-2 pr-3 text-right">{money(totals.spend, ads.currency)}</td>
                <td className="py-2 pr-3 text-right">{formatNumber(totals.impressions)}</td>
                <td className="py-2 pr-3 text-right">{formatNumber(totals.clicks)}</td>
                <td className="py-2 pr-3 text-right">{formatNumber(totals.landingPageViews)}</td>
                <td className="py-2 pr-3 text-right">{formatNumber(totals.leads)}</td>
                {showRegistrations && <td className="py-2 text-right">{formatNumber(totals.registrations)}</td>}
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-ink-3">
        «7 días» son los 7 días anteriores a hoy, como en el Administrador de anuncios. Clics = clics en el enlace; visitas = visitas a la página de destino. El
        presupuesto total suma solo las campañas activas.
        {hidden > 0 && ` ${hidden === 1 ? 'Hay 1 campaña' : `Hay ${hidden} campañas`} sin actividad esta semana que no se muestran.`}
      </p>
      <Warnings items={warnings} />
    </div>
  );
}

const ACTIVE_LIKE = new Set(['ACTIVE', 'IN_PROCESS', 'WITH_ISSUES', 'PENDING_REVIEW', 'PREAPPROVED']);

function CampaignRow({
  campaign,
  metrics,
  currency,
  showRegistrations,
}: {
  campaign: PlazafyAdsCampaign;
  metrics: PlazafyAdsMetrics;
  currency: string;
  showRegistrations: boolean;
}) {
  const status = CAMPAIGN_STATUS[campaign.effectiveStatus] ?? { label: campaign.effectiveStatus || '—', tone: 'idle' as Tone };
  return (
    <tr className="align-top">
      <td className="max-w-[22rem] py-2 pr-3">
        <p className="truncate font-medium text-ink" title={campaign.name}>
          {campaign.name}
        </p>
        <StatusBadge tone={status.tone} label={status.label} className="mt-1" />
      </td>
      <td className="py-2 pr-3 text-right font-mono tabular-nums text-ink-2" title={campaign.budgetSource === 'adsets' ? 'Suma de sus conjuntos de anuncios activos' : undefined}>
        {money(campaign.dailyBudget, currency)}
        {campaign.budgetSource === 'adsets' && <span className="block text-[10px] text-ink-3">por conjuntos</span>}
      </td>
      <td className="py-2 pr-3 text-right font-mono tabular-nums text-ink">{money(metrics.spend, currency)}</td>
      <td className="py-2 pr-3 text-right font-mono tabular-nums text-ink-2">{formatNumber(metrics.impressions)}</td>
      <td className="py-2 pr-3 text-right font-mono tabular-nums text-ink-2">{formatNumber(metrics.clicks)}</td>
      <td className="py-2 pr-3 text-right font-mono tabular-nums text-ink-2">{formatNumber(metrics.landingPageViews)}</td>
      <td className={cn('py-2 pr-3 text-right font-mono tabular-nums', metrics.leads > 0 ? 'text-ok' : 'text-ink-2')}>{formatNumber(metrics.leads)}</td>
      {showRegistrations && <td className="py-2 text-right font-mono tabular-nums text-ink-2">{formatNumber(metrics.registrations)}</td>}
    </tr>
  );
}

// ---------------------------------------------------------------- Mailchimp

const EMAIL_STATUS: Record<string, string> = {
  sending: 'Enviando',
  paused: 'En pausa',
  save: 'Borrador',
  sent: 'Enviado',
  disabled: 'Desactivado',
};

function MailchimpCard({ block, now, className }: { block: PlazafyBlock<PlazafyMailchimp>; now: number; className?: string }) {
  return (
    <Card
      icon={<Mail size={16} aria-hidden />}
      title="Mailchimp"
      className={className}
      now={now}
      checkedAt={checkedAtOf(block)}
      badge={blockBadge(block, () => (block.state === 'ok' ? <StatusBadge tone="ok" label={block.data.listName} /> : null))}
    >
      <BlockBody block={block}>
        {(mc, warnings) => (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
              <Stat label="Contactos" value={formatNumber(mc.contacts)} />
              <Stat label="Suscritos" value={formatNumber(mc.subscribed)} />
              <Stat label="Bajas" value={formatNumber(mc.unsubscribed)} hint={mc.unsubscribed7d !== null ? `${formatNumber(mc.unsubscribed7d)} en 7 días` : undefined} />
              <Stat label="Altas en 7 días" value={mc.added7d === null ? '—' : formatNumber(mc.added7d)} tone={mc.added7d ? 'ok' : undefined} />
              <Stat label="Apertura media" value={formatPercent(mc.openRate)} />
              <Stat label="Clics medio" value={formatPercent(mc.clickRate)} />
            </div>

            {mc.automations.map((automation) => (
              <div key={automation.id} className="space-y-2">
                <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-ink">
                  {automation.title}
                  {automation.status && (
                    <StatusBadge tone={automation.status === 'sending' ? 'ok' : 'idle'} label={EMAIL_STATUS[automation.status] ?? automation.status} />
                  )}
                  <span className="text-[12px] font-normal text-ink-3">{formatNumber(automation.sent)} enviados</span>
                </p>
                {automation.emails.length > 0 && (
                  <div className="scrollbar-thin -mx-4 overflow-x-auto px-4">
                    <table className="w-full min-w-[560px] text-left text-[13px]">
                      <thead>
                        <tr className="border-b border-line">
                          <th scope="col" className="label-caps py-2 pr-3 font-normal">Correo</th>
                          <th scope="col" className="label-caps py-2 pr-3 text-right font-normal">Enviados</th>
                          <th scope="col" className="label-caps py-2 pr-3 text-right font-normal">Aperturas</th>
                          <th scope="col" className="label-caps py-2 text-right font-normal">Clics</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {automation.emails.map((email) => (
                          <tr key={email.id}>
                            <td className="max-w-[28rem] py-2 pr-3">
                              <p className="truncate text-ink" title={email.title}>
                                {email.position !== null && <span className="mr-1.5 font-mono text-ink-3">{email.position}.</span>}
                                {email.title}
                                {email.status && email.status !== 'sending' && (
                                  <span className="ml-2 text-[11px] text-ink-3">({EMAIL_STATUS[email.status] ?? email.status})</span>
                                )}
                              </p>
                              {email.subject && email.subject !== email.title && <p className="truncate text-[11px] text-ink-3">{email.subject}</p>}
                            </td>
                            <td className="py-2 pr-3 text-right font-mono tabular-nums text-ink">{formatNumber(email.sent)}</td>
                            <td className="py-2 pr-3 text-right font-mono tabular-nums text-ink-2">
                              {email.uniqueOpens === null ? '—' : formatNumber(email.uniqueOpens)}
                              {email.openRate !== null && <span className="ml-1.5 text-ink-3">{formatPercent(email.openRate)}</span>}
                            </td>
                            <td className="py-2 text-right font-mono tabular-nums text-ink-2">
                              {email.uniqueClicks === null ? '—' : formatNumber(email.uniqueClicks)}
                              {email.clickRate !== null && <span className="ml-1.5 text-ink-3">{formatPercent(email.clickRate)}</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}

            {mc.automationNote && <p className="text-[12px] leading-relaxed text-ink-3">{mc.automationNote}</p>}
            <Warnings items={warnings} />
          </div>
        )}
      </BlockBody>
    </Card>
  );
}

// ---------------------------------------------------------------- Pendientes

function TasksCard({ tasks, onTasks, className }: { tasks: PlazafyTask[]; onTasks: (tasks: PlazafyTask[]) => void; className?: string }) {
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const toast = useToast();
  const confirm = useConfirm();
  const done = tasks.filter((t) => t.done).length;
  // Primero lo que falta; lo hecho, al final.
  const ordered = useMemo(() => [...tasks.filter((t) => !t.done), ...tasks.filter((t) => t.done)], [tasks]);

  async function run(id: number | null, action: () => Promise<PlazafyTask[]>) {
    setBusy(id);
    try {
      onTasks(await action());
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : 'No se pudo guardar', 'bad');
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function add(event: React.FormEvent) {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    setAdding(true);
    if (await run(null, () => api.plazafyTaskAdd(value))) setText('');
    setAdding(false);
  }

  async function remove(task: PlazafyTask) {
    const ok = await confirm({ title: 'Quitar pendiente', message: `¿Quitar «${task.text}» de la lista?`, confirmLabel: 'Quitar', danger: true });
    if (ok) await run(task.id, () => api.plazafyTaskRemove(task.id));
  }

  return (
    <Card
      icon={<ListTodo size={16} aria-hidden />}
      title="Pendientes de Plazafy"
      className={className}
      badge={<StatusBadge tone={tasks.length && done === tasks.length ? 'ok' : 'idle'} label={`${done} de ${tasks.length} hechos`} />}
    >
      <div className="flex h-full flex-col gap-3">
        {tasks.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-[13px] text-ink-3">No hay pendientes.</p>
        ) : (
          <ul className="space-y-0.5">
            {ordered.map((task) => (
              <li key={task.id} className="group flex items-start gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-white/[0.03]">
                <input
                  id={`plazafy-task-${task.id}`}
                  type="checkbox"
                  checked={task.done}
                  disabled={busy === task.id}
                  onChange={(e) => void run(task.id, () => api.plazafyTaskUpdate(task.id, { done: e.target.checked }))}
                  className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[#00ff9d]"
                />
                <label
                  htmlFor={`plazafy-task-${task.id}`}
                  className={cn('min-w-0 flex-1 cursor-pointer text-[13px] leading-snug break-words', task.done ? 'text-ink-3 line-through' : 'text-ink')}
                >
                  {task.text}
                </label>
                <IconButton
                  label={`Quitar «${task.text}»`}
                  onClick={() => void remove(task)}
                  disabled={busy === task.id}
                  className="-my-1.5 size-7 opacity-60 group-hover:opacity-100 focus-visible:opacity-100 hover:text-bad"
                >
                  <Trash2 size={13} aria-hidden />
                </IconButton>
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={add} className="mt-auto flex gap-2 pt-1">
          <label htmlFor="plazafy-task-new" className="sr-only">
            Nuevo pendiente
          </label>
          <input
            id="plazafy-task-new"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={200}
            placeholder="Añadir pendiente…"
            className={cn(inputClass, 'h-9')}
          />
          <Button type="submit" size="md" icon={<Plus size={15} aria-hidden />} loading={adding} disabled={!text.trim()}>
            <span className="max-sm:sr-only">Añadir</span>
          </Button>
        </form>
      </div>
    </Card>
  );
}
