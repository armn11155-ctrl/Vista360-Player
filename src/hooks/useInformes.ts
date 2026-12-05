import { useCallback, useEffect, useRef, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { cloudFunctions, registrarLimpiezaDeSesion } from "../config/firebase";
import type { InformeCliente } from "../types";
import { invalidarResumenInformes } from "./useResumenInformes";

export type InformesState =
  | { status: "loading" }
  | { status: "ready"; informes: InformeCliente[]; total: number; siguienteCursor: string | null }
  | { status: "error"; message: string };

export interface FiltrosInformes { anio: string; mes: string; contratoId: string }
export type UseInformesResult = InformesState & {
  recargar: () => void;
  cargarMas: () => void;
  cargandoMas: boolean;
  errorPagina: string | null;
};

type Pagina = { informes: InformeCliente[]; total: number; siguienteCursor: string | null };
type ListarReportesResponse = { ok: boolean; informes: InformeCliente[]; total?: number; siguienteCursor?: string | null };
type Entrada = Pagina & { clienteId: string; actualizadoEn: number; legacy?: boolean };
const VIGENCIA_LISTADO_MS = 5 * 60_000;
const VIGENCIA_PERSISTIDA_MS = 6 * 60 * 60_000;
const STORAGE_KEY = "vista360:informes:v2";
const MAX_CONSULTAS_CACHE = 12;
let generacionSesion = 0;

function cargarCacheInicial(): Map<string, Entrada> {
  try {
    const entradas = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as Array<[string, Entrada]>;
    return new Map(entradas.filter(([, e]) => Array.isArray(e?.informes) &&
      typeof e.actualizadoEn === "number" && Date.now() - e.actualizadoEn < VIGENCIA_PERSISTIDA_MS).slice(-MAX_CONSULTAS_CACHE));
  } catch { return new Map(); }
}
const CACHE = cargarCacheInicial();
const PETICIONES = new Map<string, Promise<Entrada>>();

function guardarCache() {
  while (CACHE.size > MAX_CONSULTAS_CACHE) CACHE.delete(CACHE.keys().next().value!);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...CACHE])); } catch { /* La memoria sigue disponible. */ }
}

registrarLimpiezaDeSesion(() => {
  generacionSesion += 1;
  CACHE.clear();
  PETICIONES.clear();
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem("vista360:informes:v1");
  } catch { /* Navegación privada. */ }
});

function paginaLocal(catalogo: Entrada, filtros: FiltrosInformes, cursor: string): Entrada {
  const filtrados = catalogo.informes.filter((i) => (!filtros.anio || i.mes.slice(0, 4) === filtros.anio) &&
    (!filtros.mes || i.mes.slice(5, 7) === filtros.mes) && (!filtros.contratoId || i.contratoId === filtros.contratoId));
  const desde = cursor.startsWith("legacy:") ? Number(cursor.slice(7)) || 0 : 0;
  const hasta = Math.min(desde + 20, filtrados.length);
  return { clienteId: catalogo.clienteId, actualizadoEn: catalogo.actualizadoEn, informes: filtrados.slice(0, hasta),
    total: filtrados.length, siguienteCursor: hasta < filtrados.length ? `legacy:${hasta}` : null };
}

function listar(clienteId: string, clave: string, filtros: FiltrosInformes | undefined, forzar: boolean, cursor = ""): Promise<Entrada> {
  const claveCompleta = JSON.stringify([clienteId, null, null, null]);
  const catalogo = CACHE.get(claveCompleta);
  // Permite publicar la interfaz antes que el servidor: una respuesta
  // antigua se reutiliza y pagina localmente, sin releer R2 por cada filtro.
  if (!forzar && filtros && catalogo?.legacy && (cursor.startsWith("legacy:") || Date.now() - catalogo.actualizadoEn < VIGENCIA_LISTADO_MS)) {
    const pagina = paginaLocal(catalogo, filtros, cursor);
    CACHE.delete(claveCompleta); CACHE.set(claveCompleta, catalogo);
    CACHE.set(clave, pagina);
    guardarCache();
    return Promise.resolve(pagina);
  }
  const cacheado = CACHE.get(clave);
  if (!forzar && !cursor && cacheado && Date.now() - cacheado.actualizadoEn < VIGENCIA_LISTADO_MS) return Promise.resolve(cacheado);
  const clavePeticion = `${clave}:${cursor}`;
  const existente = PETICIONES.get(clavePeticion);
  if (existente) return existente;
  if (!cloudFunctions) return Promise.resolve({ clienteId, informes: [], total: 0, siguienteCursor: null, actualizadoEn: Date.now() });
  const generacion = generacionSesion;
  const consulta = httpsCallable<Record<string, unknown>, ListarReportesResponse>(cloudFunctions, "listarReportesCliente");
  const peticion = consulta({ clienteId, ...(filtros ? { ...filtros, paginar: true, cursor: cursor.startsWith("legacy:") ? "" : cursor } : {}) })
    .then(({ data }) => {
      const anteriores = cursor ? CACHE.get(clave)?.informes ?? [] : [];
      const unicos = new Map([...anteriores, ...data.informes].map((i) => [i.id, i]));
      let entrada: Entrada = {
        clienteId, informes: [...unicos.values()], total: data.total ?? data.informes.length,
        siguienteCursor: data.siguienteCursor ?? null, actualizadoEn: Date.now(),
      };
      if (data.total === undefined && filtros) {
        const completa: Entrada = { ...entrada, informes: data.informes, total: data.informes.length, legacy: true };
        if (generacion === generacionSesion) CACHE.set(claveCompleta, completa);
        entrada = paginaLocal(completa, filtros, cursor);
      }
      if (generacion === generacionSesion) { CACHE.delete(clave); CACHE.set(clave, entrada); guardarCache(); }
      return entrada;
    })
    .finally(() => { if (generacion === generacionSesion) PETICIONES.delete(clavePeticion); });
  PETICIONES.set(clavePeticion, peticion);
  return peticion;
}

/** La pantalla de historial pide páginas; Detalle conserva compatibilidad.
 * Los filtros forman parte de la caché: cambiar de período nunca mezcla
 * documentos de otro año, campaña o cliente. Refrescar invalida sus variantes.
 */
export function useInformes(clienteId: string, filtros?: FiltrosInformes): UseInformesResult {
  const anio = filtros?.anio;
  const mes = filtros?.mes;
  const contratoId = filtros?.contratoId;
  const clave = JSON.stringify([clienteId, anio, mes, contratoId]);
  const claveActual = useRef(clave);
  claveActual.current = clave;
  const [state, setState] = useState<InformesState>(() => {
    const entrada = CACHE.get(clave);
    return entrada ? { status: "ready", ...entrada } : { status: "loading" };
  });
  const [cargandoMas, setCargandoMas] = useState(false);
  const [errorPagina, setErrorPagina] = useState<string | null>(null);

  const consultar = useCallback((forzar: boolean, cursor = "") => {
    if (!clienteId || !cloudFunctions) {
      setState({ status: "ready", informes: [], total: 0, siguienteCursor: null });
      return Promise.resolve();
    }
    return listar(clienteId, clave, anio === undefined ? undefined : { anio, mes: mes ?? "", contratoId: contratoId ?? "" }, forzar, cursor)
      .then((entrada) => { if (claveActual.current === clave) setState({ status: "ready", ...entrada }); })
      .catch((error: unknown) => {
        if (claveActual.current !== clave) return;
        const message = error instanceof Error ? error.message : "No se pudieron cargar los reportes.";
        if (cursor || CACHE.has(clave)) setErrorPagina(message);
        else setState({ status: "error", message });
      });
  }, [clienteId, clave, anio, mes, contratoId]);

  const recargar = useCallback(() => {
    invalidarResumenInformes(clienteId);
    for (const [key, entrada] of CACHE) if (entrada.clienteId === clienteId) CACHE.delete(key);
    setErrorPagina(null);
    void consultar(true);
  }, [clienteId, consultar]);

  const cargarMas = useCallback(() => {
    const cursor = CACHE.get(clave)?.siguienteCursor;
    if (!cursor || cargandoMas) return;
    setCargandoMas(true);
    setErrorPagina(null);
    void consultar(false, cursor).finally(() => { if (claveActual.current === clave) setCargandoMas(false); });
  }, [clave, cargandoMas, consultar]);

  useEffect(() => {
    claveActual.current = clave;
    const anterior = CACHE.get(clave);
    setState(anterior ? { status: "ready", ...anterior } : { status: "loading" });
    setCargandoMas(false);
    setErrorPagina(null);
    void consultar(false);
    return () => { if (claveActual.current === clave) claveActual.current = ""; };
  }, [clave, consultar]);

  return { ...state, recargar, cargarMas, cargandoMas, errorPagina };
}
