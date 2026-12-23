/*
 * Agentes de Plazafy: las tareas automáticas que Claude tiene programadas para Plazafy, y el agente de WhatsApp.
 * El panel no recibe nada de ellas: la lista y los horarios están aquí escritos, y la «próxima vez» se calcula
 * con la hora de Madrid. Si se cambia una tarea en Claude, hay que cambiarla también aquí.
 */
import type { PlazafyAds, PlazafyBlock } from '../../../shared/plazafy';
import type { Tone } from '../../lib/status';

export interface PlazafyAgent {
  key: string;
  name: string;
  /** Qué hace, en una frase. */
  does: string;
  /** Días en los que se ejecuta (0 = domingo), a la hora `time` de Madrid. Vacío: no va por horario. */
  days: number[];
  time: string;
  /** Cuándo, en palabras: «Cada mañana, menos los lunes». */
  when: string;
  /** Cuándo te escribe. */
  tells: string;
  /** Aún en pruebas: no trabaja con clientes de verdad. */
  testing?: boolean;
}

export const AGENTS: PlazafyAgent[] = [
  {
    key: 'anuncios',
    name: 'Anuncios',
    does: 'Mira los anuncios de Meta: si alguno está rechazado o atascado en revisión, el gasto y el coste por clic.',
    days: [0, 2, 3, 4, 5, 6],
    time: '08:36',
    when: 'Cada mañana, menos los lunes',
    tells: 'Solo te avisa si algo falla',
  },
  {
    key: 'correo',
    name: 'Correo',
    does: 'Cuenta los contactos nuevos en Mailchimp y comprueba que el correo de bienvenida sigue saliendo.',
    days: [3, 6],
    time: '19:38',
    when: 'Miércoles y sábados',
    tells: 'Te avisa si hay contactos nuevos o algo falla',
  },
  {
    key: 'redes',
    name: 'Redes',
    does: 'Revisa los posts de la semana y, si hay huecos, prepara dos propuestas para que las apruebes.',
    days: [4],
    time: '11:39',
    when: 'Los jueves',
    tells: 'Te manda sus propuestas; no publica nada',
  },
  {
    key: 'semanal',
    name: 'Revisión semanal',
    does: 'Repasa los anuncios y la web, prepara 3 posts y te manda un resumen.',
    days: [1],
    time: '08:37',
    when: 'Los lunes',
    tells: 'Te manda el resumen',
  },
  {
    key: 'whatsapp',
    name: 'WhatsApp',
    does: 'Habla con los propietarios por WhatsApp y les ayuda a publicar su plaza.',
    days: [],
    time: '',
    when: 'Cuando alguien escribe',
    tells: 'Sigue con el número de prueba',
    testing: true,
  },
];

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MADRID = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Día de la semana (0 = domingo) y minutos desde las 00:00, en Madrid. */
function madrid(now: number): { weekday: number; minutes: number } {
  const parts = MADRID.formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { weekday: Math.max(0, SHORT_DAYS.indexOf(get('weekday'))), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** «hoy a las 19:38», «mañana a las 8:36», «el jueves a las 11:39»; null si no va por horario. */
export function nextRun(agent: PlazafyAgent, now: number): string | null {
  if (!agent.days.length || !agent.time) return null;
  const [h, m] = agent.time.split(':').map(Number);
  const at = h * 60 + m;
  const { weekday, minutes } = madrid(now);
  const time = `${h}:${String(m).padStart(2, '0')}`;
  for (let d = 0; d <= 7; d++) {
    const wd = (weekday + d) % 7;
    if (!agent.days.includes(wd) || (d === 0 && at <= minutes)) continue;
    if (d === 0) return `hoy a las ${time}`;
    if (d === 1) return `mañana a las ${time}`;
    return `el ${DAY_NAMES[wd]} a las ${time}`;
  }
  return null;
}

export interface AgentStatus {
  tone: Tone;
  label: string;
  detail: string | null;
}

/** Estado que el panel puede saber de cada agente. Del de anuncios, lo que dicen los datos de Meta; del resto, que está programado. */
export function agentStatus(agent: PlazafyAgent, ads: PlazafyBlock<PlazafyAds> | null): AgentStatus {
  if (agent.testing) return { tone: 'idle', label: 'En pruebas', detail: 'Aún no atiende a nadie de verdad.' };
  if (agent.key !== 'anuncios') return { tone: 'ok', label: 'Activo', detail: null };
  if (!ads || ads.state !== 'ok') return { tone: 'idle', label: 'Activo', detail: 'El panel no tiene ahora los datos de Meta para comprobarlo.' };
  const problems = ads.data.ads.filter((a) => a.state === 'rejected' || a.state === 'issues').length;
  const review = ads.data.ads.filter((a) => a.state === 'review').length;
  if (problems) return { tone: 'warn', label: 'Aviso', detail: problems === 1 ? '1 anuncio rechazado o con problemas.' : `${problems} anuncios rechazados o con problemas.` };
  return { tone: 'ok', label: 'OK', detail: review ? (review === 1 ? '1 anuncio en revisión en Meta.' : `${review} anuncios en revisión en Meta.`) : 'Todos los anuncios funcionan.' };
}

/** Cuántos están funcionando (no en pruebas). */
export const activeAgents = AGENTS.filter((a) => !a.testing).length;
