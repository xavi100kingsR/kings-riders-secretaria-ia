export interface Env {
  DB: D1Database;
  /** Enlace a este mismo Worker (entrypoint Motor): cada paso de la emisión corre en su propia invocación. */
  MOTOR?: { paso(id: string): Promise<boolean>; respaldo(margenSegundos: number): Promise<unknown> };
  /** "local" solo en desarrollo. Cualquier otro valor exige Cloudflare Access. */
  ENTORNO?: string;
  /** Correo autorizado (Xavier). Variable del panel de Cloudflare, no del repositorio. */
  ADMIN_EMAIL?: string;
  /** Dominio del equipo de Cloudflare Access, p. ej. kingsriders.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string;
  /** Audiencia (AUD) de la aplicación de Access que protege este servicio. */
  ACCESS_AUD?: string;
  /** Datos del emisor en JSON (RUC, razón social, direcciones, estab, ptoEmi...). Variable del panel. */
  EMISOR_JSON?: string;
  /** URL pública de este servicio, para los enlaces de aprobación. */
  URL_PUBLICA?: string;
  /** Secretos (nunca en el repositorio). */
  FIRMA_KEK?: string; // clave maestra para cifrar la firma en la base de datos
  RESPALDO_CLAVE?: string; // clave para cifrar respaldos
  /** Habilita la página para cargar el .p12. Debe quedar en "no" hasta que Xavier lo autorice. */
  PERMITIR_CARGA_FIRMA?: string;
  /** Solo en local: simulador del SRI y certificado ficticio. */
  SRI_URL_LOCAL?: string;
  FIRMA_P12_B64_LOCAL?: string;
  FIRMA_P12_CLAVE_LOCAL?: string;
  AUTH_LOCAL_EMAIL?: string;
}
