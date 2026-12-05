import { useEffect, useRef, useState } from "react";
import { mensajeDeError } from "../../utils/errores";
import { subirFotoReporteR2 } from "../../config/r2";
import { httpsCallable } from "firebase/functions";
import { useInformes } from "../../hooks/useInformes";
import { cloudFunctions } from "../../config/firebase";
import type { Cliente, Contrato, Panel } from "../../types";
import { panelesDeContrato } from "../../types";
import { agruparPorMes, etiquetaMes } from "../../utils/informesGrouping";
import ClientScreenHeader from "../ClientScreenHeader";
import { PhotoCropQueueModal } from "../PhotoCropQueueModal";
import { ReportCard } from "../ReportCard";
import { nombreCampanaVisibleEnReporte } from "../../utils/reportCampaignName";
import { borrarBorradorReporte, claveBorradorReporte, guardarBorradorReporte, leerBorradorReporte } from "../../utils/reportDrafts";
import { hoyEnPeru } from "../../utils/fechas";

interface Props {
  cliente: Cliente | null;
  clienteId: string;
  hayContratos: boolean;
  contratos?: Contrato[];
  paneles?: Record<string, Panel>;
  isAdmin?: boolean;
  uid?: string;
  abrirGenerador?: boolean;
  onMenuClick?: () => void;
  onNotifClick?: () => void;
  totalNotifs?: number;
}

type FotoReporte = {
  id: string;
  nombre: string;
  dataUrl: string;
};

type GenerarReporteResponse = {
  ok: boolean;
  url: string;
  bytes: number;
};

type PanelFotosPayload = {
  panelId: string;
  panelNombre?: string;
  fotos: { url: string; fecha: string }[];
};

function mesActual() {
  return hoyEnPeru().slice(0, 7);
}

const NOMBRES_MES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

function aniosDisponibles() {
  const actual = new Date().getFullYear();
  const anios: number[] = [];
  for (let a = actual - 3; a <= 2080; a++) anios.push(a);
  return anios;
}

/** Solo para el selector de dia (referencia visual) -- el reporte
 *  generado sigue siendo del mes completo, el dia no cambia que fotos
 *  entran. */
function diasDelMes(mes: string) {
  const [year, month] = mes.split("-").map(Number);
  if (!year || !month) return 31;
  return new Date(year, month, 0).getDate();
}

function nombreCliente(cliente: Cliente | null) {
  return cliente?.empresa || cliente?.contacto || "cliente";
}



export default function Reportes({ cliente, clienteId, hayContratos, contratos = [], paneles = {}, isAdmin, uid, abrirGenerador, onMenuClick, onNotifClick, totalNotifs }: Props) {
  const generadorRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (abrirGenerador) generadorRef.current?.setAttribute("open", "");
  }, [abrirGenerador]);
  const [mes, setMes] = useState(() => mesActual());
  // Selector de año/mes para ENCONTRAR un reporte viejo rápido -- antes
  // solo se podía bajar haciendo scroll por todos los meses. "" en
  // cualquiera de los dos significa "Todos" (sin filtrar por ese eje).
  const [filtroAnio, setFiltroAnio] = useState(() => hoyEnPeru().slice(0, 4));
  const [filtroMes, setFiltroMes] = useState("");
  // Filtro por campaña -- distinto del contratoId de más abajo (ese es
  // para elegir a QUÉ campaña se le genera un reporte nuevo). "" acá
  // significa "Todas las campañas".
  const [filtroCampana, setFiltroCampana] = useState("");
  const informesState = useInformes(clienteId, { anio: filtroAnio, mes: filtroMes, contratoId: filtroCampana });
  const informes = informesState.status === "ready" ? informesState.informes : [];
  // Rango fijo 2026-2080, en orden ascendente (2026 primero, 2080 al
  // final -- se pidió específicamente ese orden) -- en vez de solo los
  // años que ya tienen reportes, así el filtro también sirve para ir
  // directo a un año futuro que todavía no tiene nada.
  const aniosConReportes = Array.from({ length: 2080 - 2026 + 1 }, (_, i) => String(2026 + i));
  const informesFiltrados = informes.filter((i) => {
    if (filtroAnio && i.mes.slice(0, 4) !== filtroAnio) return false;
    if (filtroMes && i.mes.slice(5, 7) !== filtroMes) return false;
    if (filtroCampana && i.contratoId !== filtroCampana) return false;
    return true;
  });
  // Solo de referencia visual (no se envia al generar el reporte, que
  // sigue siendo por mes completo) -- el admin pidio poder ver/elegir
  // un dia junto al mes y año.
  const [dia, setDia] = useState(() => hoyEnPeru().slice(8, 10));
  const [generando, setGenerando] = useState(false);
  const [colaRecorte, setColaRecorte] = useState<File[] | null>(null);
  // A cual panel pertenece la cola de recorte actual -- el reporte
  // siempre se genera por campaña, así que siempre hay un panel de
  // destino (uno o varios, según cuantos paneles tenga la campaña).
  const [colaRecortePanelId, setColaRecortePanelId] = useState<string | null>(null);
  const [mensajeAdmin, setMensajeAdmin] = useState<string | null>(null);
  const [mensajeAdminTipo, setMensajeAdminTipo] = useState<"ok" | "error">("ok");

  // El reporte se genera SIEMPRE por campaña (ya no por panel suelto)
  // -- se elige la campaña de este cliente y, si tiene 2+ paneles, se
  // pide una foto por cada uno (en vez de una sola bandeja de fotos
  // sin distinguir de que panel es cada una). Por defecto se deja
  // elegida la primera campaña de la lista.
  const [contratoId, setContratoId] = useState(() => contratos[0]?.id ?? "");
  const contratoSeleccionado = contratos.find((c) => c.id === contratoId) ?? contratos[0];
  const panelIdsCampana = contratoSeleccionado ? panelesDeContrato(contratoSeleccionado) : [];
  const [fotosPorPanel, setFotosPorPanel] = useState<Record<string, FotoReporte[]>>({});
  const [claveCargada, setClaveCargada] = useState<string | null>(null);
  const [estadoBorrador, setEstadoBorrador] = useState<"cargando" | "guardando" | "guardado" | "error">("cargando");
  const claveBorrador = isAdmin && uid && contratoSeleccionado
    ? claveBorradorReporte(uid, clienteId, contratoSeleccionado.id, mes)
    : null;
  const cantidadFotos = panelIdsCampana.reduce((total, id) => total + (fotosPorPanel[id]?.length ?? 0), 0);

  useEffect(() => {
    if (!claveBorrador) return;
    let cancelado = false;
    setClaveCargada(null);
    setEstadoBorrador("cargando");
    setFotosPorPanel({});
    void leerBorradorReporte(claveBorrador)
      .then((borrador) => {
        if (cancelado) return;
        setFotosPorPanel(borrador?.fotosPorPanel ?? {});
        setDia((actual) => String(Math.min(Math.max(Number(borrador?.dia ?? actual) || 1, 1), diasDelMes(mes))).padStart(2, "0"));
        setClaveCargada(claveBorrador);
        setEstadoBorrador("guardado");
      })
      .catch(() => {
        if (cancelado) return;
        setEstadoBorrador("error");
      });
    return () => { cancelado = true; };
  }, [claveBorrador, mes]);

  useEffect(() => {
    if (!claveBorrador || claveCargada !== claveBorrador) return;
    let activo = true;
    const hayFotos = Object.values(fotosPorPanel).some((fotos) => fotos.length > 0);
    if (hayFotos) setEstadoBorrador("guardando");
    const operacion = hayFotos
      ? guardarBorradorReporte(claveBorrador, { dia, fotosPorPanel, guardadoEn: Date.now() })
      : borrarBorradorReporte(claveBorrador);
    void operacion.then(() => { if (activo) setEstadoBorrador("guardado"); }).catch(() => { if (activo) setEstadoBorrador("error"); });
    return () => { activo = false; };
  }, [claveBorrador, claveCargada, dia, fotosPorPanel]);

  const ubicacionAuto = panelIdsCampana.map((id) => paneles[id]?.nombre).filter(Boolean).join(" + ")
    || cliente?.ciudad || "Ubicación del cliente";

  function labelCampana(c: Contrato) {
    const ids = panelesDeContrato(c);
    const nombres = ids.map((id) => paneles[id]?.nombre ?? id).join(" + ");
    return `${c.nombre || nombres || "Campaña"} (${c.inicio} – ${c.fin})`;
  }

  /** Casos propios de la generación de PDF, que merecen un texto más
   *  concreto que el genérico. Todo lo demás cae en mensajeDeError, que ya
   *  sabe traducir permisos, sesión vencida y falta de red.
   *
   *  Se le pega el código/mensaje técnico crudo al final entre paréntesis
   *  A PROPOSITO -- mensajeDeError() puede mostrar "Sin conexión" incluso
   *  cuando el celular SÍ tiene señal (navigator.onLine da falsos negativos
   *  en algunos navegadores, y ese chequeo pisa cualquier otro motivo real
   *  si el error no trae un código reconocido). Sin el detalle crudo no hay
   *  forma de saber si de verdad fue la red o algo distinto se estaba
   *  disfrazando de "sin conexión". */
function mensajeErrorReporte(error: unknown) {
    const raw = error instanceof Error ? error.message.toLowerCase() : "";
    const codigo = (error as { code?: unknown })?.code;
    const crudo =
      typeof codigo === "string"
        ? codigo
        : error instanceof Error
          ? error.message
          : String(error);
    const detalle = crudo ? ` (detalle técnico: ${crudo})` : "";

    if (raw.includes("not-found")) {
      return `No encuentro la función para generar PDFs. Falta desplegar las Functions.${detalle}`;
    }
    if (raw.includes("internal")) {
      return `${mensajeDeError(error, "No se pudo generar el PDF. Revisa la configuración de almacenamiento.")}${detalle}`;
    }
    return `${mensajeDeError(error, "No se pudo generar el reporte.")}${detalle}`;
  }

  function agregarFotos(files: FileList | null, panelId: string) {
    if (!files?.length) return;
    const actuales = fotosPorPanel[panelId]?.length ?? 0;
    const imagenes = Array.from(files)
      .filter((file) => file.type.startsWith("image/"))
      .slice(0, Math.max(0, 12 - actuales));
    if (imagenes.length === 0) {
      setMensajeAdminTipo("error");
      setMensajeAdmin("Selecciona archivos de imagen.");
      return;
    }
    setMensajeAdmin(null);
    setColaRecortePanelId(panelId);
    setColaRecorte(imagenes);
  }

  function alTerminarRecorte(resultados: { dataUrl: string; nombre: string }[]) {
    const nuevas: FotoReporte[] = resultados.map((r) => ({
      id: `${r.nombre}-${Date.now()}-${crypto.randomUUID()}`,
      nombre: r.nombre,
      dataUrl: r.dataUrl,
    }));
    const panelId = colaRecortePanelId;
    if (panelId) {
      setFotosPorPanel((actuales) => ({
        ...actuales,
        [panelId]: [...(actuales[panelId] ?? []), ...nuevas].slice(0, 12),
      }));
    }
    setColaRecorte(null);
    setColaRecortePanelId(null);
  }

  function quitarFoto(id: string, panelId: string) {
    setFotosPorPanel((actuales) => ({
      ...actuales,
      [panelId]: (actuales[panelId] ?? []).filter((foto) => foto.id !== id),
    }));
  }

  async function generarReporte() {
    if (!cloudFunctions || generando || !contratoSeleccionado) return;
    setGenerando(true);
    setMensajeAdmin(null);
    try {
      const generarReporteCliente = httpsCallable<
        {
          clienteId: string;
          mes: string;
          dia: string;
          panelId?: string;
          contratoId?: string;
          panelesFotos?: PanelFotosPayload[];
        },
        GenerarReporteResponse
      >(cloudFunctions, "generarReporteCliente");

      // Antes se mandaba la fecha real de HOY para cada foto, sin
      // importar que dia/mes eligio el admin arriba -- por eso las
      // paginas de evidencia mostraban la fecha de hoy en vez de la
      // fecha del reporte. Ahora usan la misma fecha seleccionada.
      const fecha = `${mes}-${dia}`;

      // Las fotos se suben PRIMERO a R2 y a la función solo le van las
      // claves. Antes viajaban enteras en base64 dentro de la llamada, y
      // como una llamada a Cloud Functions no puede pasar de 10 MB, un
      // reporte con muchos paneles fallaba sin explicación posible.
      // Ahora el peso de la llamada no depende de cuántas fotos haya.
      //
      // El servidor borra estas copias en cuanto quedan dentro del PDF.
      // Se suben de a 4 en paralelo. Una por una, 40 fotos serían casi un
      // minuto de espera; todas de golpe saturan la conexión del celular y
      // empiezan a fallar por timeout. Cuatro es un punto intermedio que
      // aprovecha la conexión sin ahogarla.
      const pendientes: { panelId: string; indice: number; dataUrl: string }[] = [];
      panelIdsCampana.forEach((id) => {
        (fotosPorPanel[id] ?? []).forEach((foto, indice) => {
          pendientes.push({ panelId: id, indice, dataUrl: foto.dataUrl });
        });
      });

      const claves = new Map<string, string>();
      const subidasPorContenido = new Map<string, Promise<string>>();
      const subirUnaVez = (dataUrl: string) => {
        let subida = subidasPorContenido.get(dataUrl);
        if (!subida) { subida = subirFotoReporteR2(dataUrl); subidasPorContenido.set(dataUrl, subida); }
        return subida;
      };
      let subidas = 0;
      let usarRespaldoEnLlamada = false;
      const EN_PARALELO = 4;
      try {
        for (let i = 0; i < pendientes.length; i += EN_PARALELO) {
          const lote = pendientes.slice(i, i + EN_PARALELO);
          const resultados = await Promise.allSettled(
            lote.map((item) => subirUnaVez(item.dataUrl))
          );
          resultados.forEach((resultado, indice) => {
            if (resultado.status === "fulfilled") {
              const item = lote[indice];
              claves.set(`${item.panelId}:${item.indice}`, resultado.value);
            }
          });
          const fallida = resultados.find((resultado) => resultado.status === "rejected");
          if (fallida?.status === "rejected") throw fallida.reason;
          subidas += lote.length;
          setMensajeAdminTipo("ok");
          setMensajeAdmin(`Subiendo fotos… ${subidas} de ${pendientes.length}`);
        }
      } catch (errorSubida) {
        // Respaldo seguro: las fotos pendientes viajan por la misma
        // callable autenticada del generador. No abre el bucket ni cambia
        // CORS. El tope deja holgura bajo el límite del payload.
        const pendientesSinClave = pendientes.filter(
          (item) => !claves.has(`${item.panelId}:${item.indice}`)
        );
        const bytesRespaldo = pendientesSinClave.reduce((total, item) => total + item.dataUrl.length, 0);
        const MAX_RESPALDO_BASE64 = 7 * 1024 * 1024;
        if (bytesRespaldo > MAX_RESPALDO_BASE64) throw errorSubida;
        usarRespaldoEnLlamada = true;
        setMensajeAdminTipo("ok");
        setMensajeAdmin("La subida se interrumpió; continuando por el canal seguro alternativo…");
      }
      setMensajeAdmin("Armando el PDF…");

      const panelesConClaves = panelIdsCampana.map((id) => ({
        panelId: id,
        panelNombre: paneles[id]?.nombre,
        fotos: (fotosPorPanel[id] ?? [])
          .map((foto, indice) =>
            claves.get(`${id}:${indice}`) ?? (usarRespaldoEnLlamada ? foto.dataUrl : undefined)
          )
          .filter((k): k is string => Boolean(k))
          .map((url) => ({ url, fecha })),
      }));

      await generarReporteCliente({
        clienteId,
        mes,
        dia,
        contratoId: contratoSeleccionado.id,
        panelId: panelIdsCampana[0] || undefined,
        panelesFotos: panelesConClaves,
      });
      setMensajeAdminTipo("ok");
      setMensajeAdmin("Reporte generado. Ya puedes verlo y enviarlo desde la lista.");
      setFotosPorPanel({});
      if (claveBorrador) void borrarBorradorReporte(claveBorrador).catch(() => undefined);
      informesState.recargar();
    } catch (error) {
      setMensajeAdminTipo("error");
      setMensajeAdmin(mensajeErrorReporte(error));
    } finally {
      setGenerando(false);
    }
  }

  return (
    <div>
      <ClientScreenHeader
        title="Reportes"
        className="evidencias-header reports-header"
        onMenuClick={onMenuClick}
        onNotifClick={onNotifClick}
        totalNotifs={totalNotifs}
      />

      <div className="reports-screen-body reports-history-screen-body">
        <section className="reports-intro" aria-label="Introducción a reportes">
          <div>
            <span className="portal-eyebrow">EVIDENCIA · VISTA360 PLAYER</span>
            <h2>Tu impacto, documentado.</h2>
            <p>Consulta la actividad de cada campaña y comparte sus resultados desde un solo lugar.</p>
          </div>
          {informesState.status === "ready" && <div className="reports-intro-count" aria-label={`${informesState.total} ${informesState.total === 1 ? "reporte" : "reportes"}`}>
            <strong>{String(informesState.total).padStart(2, "0")}</strong>
            <span>{informesState.total === 1 ? "reporte" : "reportes"}</span>
          </div>}
        </section>
        {isAdmin && (
          <details className="report-admin-panel" ref={generadorRef}>
            <summary className="report-admin-header">
              <div className="report-admin-icon">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="17" rx="3" />
                  <path d="M3 9h18" />
                  <path d="M8 2.5v3M16 2.5v3" />
                  <path d="M12 13v5M9.5 15.5h5" />
                </svg>
              </div>
              <div className="report-admin-copy">
                <div className="report-admin-title">Nuevo reporte</div>
                <div className="report-admin-sub">
                  Genera y publica un PDF para este cliente.
                </div>
              </div>
              <span className="report-admin-toggle" aria-hidden="true">
                <span>Configurar</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="m6 9 6 6 6-6" /></svg>
              </span>
            </summary>
            <div className="report-admin-content">
            <div className="report-admin-controls">
              <div className="report-campaign-field">
                <span>Campaña</span>
                {contratos.length > 0 ? (
                  <select
                    className="reports-panel-select"
                    value={contratoSeleccionado?.id ?? ""}
                    onChange={(e) => { setContratoId(e.target.value); setFotosPorPanel({}); }}
                    aria-label="Elegir campaña para el reporte"
                  >
                    {contratos.map((c) => (
                      <option key={c.id} value={c.id}>
                        {labelCampana(c)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="report-campaign-panels-hint">
                    Este cliente todavía no tiene ninguna campaña creada -- crea una primero desde
                    "Nueva campaña" para poder generar su reporte.
                  </div>
                )}
              </div>
              <div className="report-month-field">
                <span>Fecha del reporte</span>
                <div className="report-month-selects">
                  <select
                    className="report-month-select report-month-select-dia"
                    value={dia}
                    onChange={(e) => setDia(e.target.value)}
                    aria-label="Día"
                  >
                    {Array.from({ length: diasDelMes(mes) }, (_, i) => String(i + 1).padStart(2, "0")).map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                  <select
                    className="report-month-select"
                    value={mes.slice(5, 7)}
                    onChange={(e) => { setMes(`${mes.slice(0, 4)}-${e.target.value}`); setFotosPorPanel({}); }}
                    aria-label="Mes"
                  >
                    {NOMBRES_MES.map((nombre, i) => (
                      <option key={nombre} value={String(i + 1).padStart(2, "0")}>
                        {nombre}
                      </option>
                    ))}
                  </select>
                  <select
                    className="report-month-select report-month-select-anio"
                    value={mes.slice(0, 4)}
                    onChange={(e) => { setMes(`${e.target.value}-${mes.slice(5, 7)}`); setFotosPorPanel({}); }}
                    aria-label="Año"
                  >
                    {aniosDisponibles().map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <button
                className="report-generate-btn"
                type="button"
                onClick={generarReporte}
                disabled={!contratoSeleccionado || !mes || generando || estadoBorrador === "cargando"}
              >
                {generando ? "Generando..." : "Generar PDF"}
              </button>
            </div>
            <div className="report-auto-data">
              <span>Cliente: {nombreCliente(cliente)}</span>
              <span>Ubicación: {ubicacionAuto}</span>
            </div>
            {cantidadFotos > 0 && (
              <div className="report-draft-status" role="status">
                <span>{cantidadFotos} {cantidadFotos === 1 ? "foto preparada" : "fotos preparadas"} · {estadoBorrador === "guardado" ? "Borrador guardado en este dispositivo" : estadoBorrador === "guardando" ? "Guardando borrador…" : estadoBorrador === "error" ? "No se pudo guardar; genera el PDF antes de salir" : "Recuperando borrador…"}</span>
                <button type="button" onClick={() => { setFotosPorPanel({}); if (claveBorrador) void borrarBorradorReporte(claveBorrador).catch(() => undefined); }}>Descartar</button>
              </div>
            )}
            {panelIdsCampana.length > 0 && (
              <div className="report-campaign-panels">
                {panelIdsCampana.length > 1 && (
                  <div className="report-campaign-panels-hint">
                    Esta campaña tiene {panelIdsCampana.length} paneles — sube las fotos de evidencia de cada uno
                    por separado, así el PDF sale organizado por panel.
                  </div>
                )}
                {panelIdsCampana.map((id) => {
                  const p = paneles[id];
                  const direccion = p ? [p.direccion, p.ciudad].filter(Boolean).join(", ") : "";
                  const fotosPanel = fotosPorPanel[id] ?? [];
                  return (
                    <div className="report-campaign-panel-box" key={id}>
                      <div className="report-campaign-panel-header">
                        <div>
                          <div className="report-campaign-panel-name">{p?.nombre ?? id}</div>
                          {direccion && <div className="report-campaign-panel-sub">{direccion}</div>}
                        </div>
                        <label className="report-campaign-panel-add">
                          <input
                            type="file"
                            accept="image/*"
                            multiple
                            disabled={estadoBorrador === "cargando"}
                            onChange={(e) => {
                              agregarFotos(e.target.files, id);
                              e.currentTarget.value = "";
                            }}
                          />
                          <span>Agregar fotos</span>
                        </label>
                        <label className="report-campaign-panel-add report-camera-button">
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            disabled={estadoBorrador === "cargando"}
                            onChange={(e) => { agregarFotos(e.target.files, id); e.currentTarget.value = ""; }}
                          />
                          <span>Tomar foto</span>
                        </label>
                      </div>
                      {fotosPanel.length > 0 && (
                        <div className="report-photo-grid">
                          {fotosPanel.map((foto, index) => (
                            <div className="report-photo-thumb" key={foto.id}>
                              <img src={foto.dataUrl} alt={`Foto ${index + 1}`} loading="lazy" decoding="async" />
                              <button type="button" onClick={() => quitarFoto(foto.id, id)} aria-label="Quitar foto">
                                ×
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {mensajeAdmin && (
              <div className={`report-admin-status ${mensajeAdminTipo === "error" ? "error" : "ok"}`}>
                {mensajeAdmin}
              </div>
            )}
            </div>
          </details>
        )}

        {!hayContratos && (
          <div className="report-empty-state">
            <div className="report-empty-icon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#0877FF" strokeWidth="2">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
            </div>
            <div className="report-empty-title">Sin campañas para reportar</div>
            <div className="report-empty-sub">Cuando este cliente tenga una campaña activa, podrás generar su reporte mensual.</div>
          </div>
        )}

        {hayContratos && informesState.status === "loading" && (
          <div className="document-friendly-loader" role="status" aria-live="polite">
            <span className="document-friendly-loader-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path d="M7 2.5h7l4 4V21H7V2.5Z" />
                <path d="M14 2.5V7h4M10 12h5M10 15.5h5" />
              </svg>
              <i />
            </span>
            <span className="document-friendly-loader-copy">
              <strong>Preparando tus reportes</strong>
              <small>Organizando los documentos más recientes…</small>
            </span>
            <span className="document-friendly-loader-track" aria-hidden="true"><i /></span>
          </div>
        )}

        {hayContratos && informesState.status === "error" && (
          <div className="report-admin-status error" style={{ marginTop: 24 }}>
            No se pudo cargar la lista de reportes: {informesState.message}
          </div>
        )}

        {hayContratos && informesState.status === "ready" && informes.length === 0 && (
          <div className="report-empty-state">
            <div className="report-empty-icon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#0877FF" strokeWidth="2">
                <line x1="18" y1="20" x2="18" y2="10" />
                <line x1="12" y1="20" x2="12" y2="4" />
                <line x1="6" y1="20" x2="6" y2="14" />
              </svg>
            </div>
            <div className="report-empty-title">Sin reportes en este período</div>
            <div className="report-empty-sub">Elige otro año o mes para consultar el historial.</div>
          </div>
        )}

        {hayContratos && (
          <div className="reports-filter-stack">
            {contratos.length > 1 && (
              <select
                className="reports-filter-select reports-filter-select-full"
                value={filtroCampana}
                onChange={(e) => setFiltroCampana(e.target.value)}
                aria-label="Filtrar por campaña"
              >
                <option value="">Todas las campañas</option>
                {contratos.map((c) => (
                  <option key={c.id} value={c.id}>{labelCampana(c)}</option>
                ))}
              </select>
            )}
            <div className="reports-filter-bar">
              <select
                className="reports-filter-select"
                value={filtroAnio}
                onChange={(e) => setFiltroAnio(e.target.value)}
                aria-label="Filtrar por año"
              >
                <option value="">Todos los años</option>
                {aniosConReportes.map((a) => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </select>
              <select
                className="reports-filter-select"
                value={filtroMes}
                onChange={(e) => setFiltroMes(e.target.value)}
                aria-label="Filtrar por mes"
              >
                <option value="">Todos los meses</option>
                {NOMBRES_MES.map((nombre, i) => (
                  <option key={nombre} value={String(i + 1).padStart(2, "0")}>{nombre}</option>
                ))}
              </select>
            </div>
          </div>
        )}

        {informes.length > 0 && informesFiltrados.length === 0 && (
          <div className="report-empty-state">
            <div className="report-empty-title">Sin reportes en ese período</div>
            <div className="report-empty-sub">Prueba con otra campaña, año o mes, o vuelve a "Todos" para ver la lista completa.</div>
          </div>
        )}

        {informesFiltrados.length > 0 &&
          agruparPorMes(informesFiltrados).map((grupo) => (
            <div key={grupo.mes}>
              <div className="reports-month-header">{etiquetaMes(grupo.mes)}</div>
              <div className={`reports-list${isAdmin ? "" : " reports-list-client"}`}>
                {grupo.items.map((informe) => (
                  <ReportCard
                    key={informe.id}
                    informe={informe}
                    cliente={cliente}
                    clienteId={clienteId}
                    nombreCampanaActual={nombreCampanaVisibleEnReporte(informe, contratos, paneles)}
                    isAdmin={isAdmin}
                    onEliminado={informesState.recargar}
                  />
                ))}
              </div>
            </div>
          ))}
        {hayContratos && (
          <div className="reports-history-actions">
            <p aria-live="polite">{informesState.status === "ready" ? `${informes.length} de ${informesState.total} reportes` : "Consultando reportes…"}</p>
            <button type="button" onClick={informesState.recargar} disabled={informesState.cargandoMas}>Actualizar</button>
            {informesState.status === "ready" && informesState.siguienteCursor && (
              <button type="button" onClick={informesState.cargarMas} disabled={informesState.cargandoMas}>
                {informesState.cargandoMas ? "Cargando…" : "Ver más reportes"}
              </button>
            )}
          </div>
        )}
        {informesState.errorPagina && <p role="alert" className="report-admin-status error">{informesState.errorPagina}</p>}
      </div>

      {colaRecorte && colaRecorte.length > 0 && (
        <PhotoCropQueueModal
          fotos={colaRecorte}
          onCompletar={alTerminarRecorte}
          onCancelar={() => setColaRecorte(null)}
        />
      )}
    </div>
  );
}
