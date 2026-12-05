const SEMANA_MS = 7 * 24 * 60 * 60_000;
const clave = (uid: string) => `vista360:push-pospuesto:${uid}`;

/** Preferencia local: posponer el aviso no consulta ni escribe en Firebase. */
export function notificacionesPospuestas(uid?: string): boolean {
  if (!uid) return false;
  try {
    return Number(localStorage.getItem(clave(uid)) ?? 0) > Date.now();
  } catch {
    return false;
  }
}

export function posponerNotificaciones(uid?: string): void {
  if (!uid) return;
  try {
    localStorage.setItem(clave(uid), String(Date.now() + SEMANA_MS));
  } catch {
    // La persona puede continuar aunque el navegador no permita persistir.
  }
}
