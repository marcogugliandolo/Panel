/*
 * Sección Plazafy: lo que el servidor del panel consulta (con caché) y devuelve a la interfaz.
 * Nunca claves. De los clientes, solo lo que se pinta: los últimos registrados (nombre, email, alta y marcas), sin teléfonos.
 */

/** Estado del bloque: sin variables, con la configuración a medias, con error o con datos. */
export type PlazafyBlock<T> =
  | { state: 'unconfigured'; missing: string[] }
  /** Falta algo por activar (en Plazafy o en el stack): no es una avería. */
  | { state: 'setup'; message: string; checkedAt: number }
  | { state: 'error'; error: string; checkedAt: number }
  | { state: 'ok'; data: T; checkedAt: number; warnings?: string[] };

/** Un cliente registrado en plazafy.es. */
export interface PlazafyClientUser {
  createdAt: number | null;
  name: string;
  email: string | null;
  /** Por dónde se dio de alta, si Plazafy lo dice: «web», «app», «WhatsApp»… */
  origin: string | null;
  /** Su email está en Mailchimp con la etiqueta de los propietarios (formulario de los anuncios de Meta). */
  fromMeta: boolean;
  /** Fecha en la que dejó sus datos en el formulario, si Mailchimp la da. */
  metaAt: number | null;
  spots: number;
  chargesEnabled: boolean;
  bookings: number;
}

export interface PlazafyFunnelStep {
  key: 'meta' | 'registered' | 'spot' | 'charges' | 'booking';
  label: string;
  /** De los contactos de Meta; null sin el cruce con Mailchimp. */
  meta: number | null;
  /** De todos los clientes (no aplica al primer paso). */
  total: number | null;
}

export interface PlazafyClients {
  users: number;
  new7d: number | null;
  new30d: number | null;
  spots: number | null;
  /** Plazas cuyo propietario tiene los cobros activos (las que se ven en la web). */
  visibleSpots: number | null;
  bookings: number | null;
  confirmedBookings: number | null;
  revenue: number | null;
  /** Cuentas internas que Plazafy no cuenta (admin, Plazafy Demo). */
  internalExcluded: number | null;
  /** Cuentas propias o de prueba que el panel quita además (PLAZAFY_EXCLUDE_EMAILS y PLAZAFY_EXCLUDE_DOMAINS). */
  testExcluded: number;
  /** Cuándo generó Plazafy el resumen. */
  generatedAt: number | null;
  funnel: {
    /** Si se ha podido cruzar con Mailchimp (y por tanto hay columna «de Meta»). */
    mailchimp: boolean;
    /** Por qué no se ha podido cruzar con Mailchimp, si estaba configurado y ha fallado. */
    metaNote: string | null;
    steps: PlazafyFunnelStep[];
  };
  /** Últimos registrados, el más reciente primero. */
  recent: PlazafyClientUser[];
}

export interface PlazafySummary {
  clients: PlazafyBlock<PlazafyClients>;
  /** Minutos que se guardan los datos antes de volver a pedirlos. */
  cacheMinutes: number;
}
