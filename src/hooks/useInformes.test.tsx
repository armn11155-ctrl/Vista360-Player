import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";

const m = vi.hoisted(() => ({ llamar: vi.fn(), limpiar: (() => {}) as () => void }));
vi.mock("firebase/functions", () => ({ httpsCallable: () => m.llamar }));
vi.mock("../config/firebase", () => ({ cloudFunctions: {}, registrarLimpiezaDeSesion: (fn: () => void) => { m.limpiar = fn; } }));
vi.mock("./useResumenInformes", () => ({ invalidarResumenInformes: vi.fn() }));
import { useInformes } from "./useInformes";

const filtros = { anio: "2026", mes: "", contratoId: "" };
beforeEach(() => { m.limpiar(); m.llamar.mockReset(); localStorage.clear(); });

describe("historial paginado y caché de reportes", () => {
  it("funciona en StrictMode, reutiliza la primera página y suma la siguiente sin duplicados", async () => {
    m.llamar.mockResolvedValueOnce({ data: { informes: [{ id: "a" }, { id: "b" }], total: 3, siguienteCursor: "2026-10" } });
    const vista = renderHook(() => useInformes("cliente-1", filtros), { wrapper: StrictMode });
    await waitFor(() => expect(vista.result.current.status).toBe("ready"));
    expect(m.llamar).toHaveBeenCalledTimes(1);
    m.llamar.mockResolvedValueOnce({ data: { informes: [{ id: "b" }, { id: "c" }], total: 3, siguienteCursor: null } });
    act(() => vista.result.current.cargarMas());
    await waitFor(() => expect(vista.result.current).toMatchObject({ status: "ready", informes: [{ id: "a" }, { id: "b" }, { id: "c" }], siguienteCursor: null }));
    expect(m.llamar.mock.calls[1][0]).toMatchObject({ paginar: true, anio: "2026", cursor: "2026-10" });
    vista.unmount();
    const regreso = renderHook(() => useInformes("cliente-1", filtros));
    expect(regreso.result.current.status).toBe("ready");
    await act(async () => {});
    expect(m.llamar).toHaveBeenCalledTimes(2);
  });

  it("ignora una respuesta antigua si la persona cambia de período", async () => {
    let responderVieja!: (data: any) => void;
    m.llamar.mockImplementationOnce(() => new Promise((resolve) => { responderVieja = resolve; }));
    const vista = renderHook(({ anio }) => useInformes("cliente-2", { ...filtros, anio }), { initialProps: { anio: "2025" } });
    m.llamar.mockResolvedValueOnce({ data: { informes: [{ id: "nuevo" }], total: 1 } });
    vista.rerender({ anio: "2026" });
    await waitFor(() => expect(vista.result.current).toMatchObject({ status: "ready", informes: [{ id: "nuevo" }] }));
    await act(async () => { responderVieja({ data: { informes: [{ id: "antiguo" }], total: 1 } }); });
    expect(vista.result.current).toMatchObject({ status: "ready", informes: [{ id: "nuevo" }] });
  });

  it("conserva los documentos visibles y permite reintentar si falla otra página", async () => {
    m.llamar.mockResolvedValueOnce({ data: { informes: [{ id: "a" }], total: 2, siguienteCursor: "2026-10" } });
    const vista = renderHook(() => useInformes("cliente-3", filtros));
    await waitFor(() => expect(vista.result.current.status).toBe("ready"));
    m.llamar.mockRejectedValueOnce(new Error("Sin conexión"));
    act(() => vista.result.current.cargarMas());
    await waitFor(() => expect(vista.result.current.errorPagina).toBe("Sin conexión"));
    expect(vista.result.current).toMatchObject({ status: "ready", informes: [{ id: "a" }], siguienteCursor: "2026-10", cargandoMas: false });
  });
  it("pagina respuestas antiguas y cambia filtros sin repetir llamadas al servidor", async () => {
    const informes = Array.from({ length: 25 }, (_, i) => ({ id: `r${i}`, mes: "2026-12", contratoId: i < 5 ? "campana-a" : "campana-b" }));
    m.llamar.mockResolvedValueOnce({ data: { informes } });
    const vista = renderHook(({ contratoId }) => useInformes("cliente-legacy", { ...filtros, contratoId }), { initialProps: { contratoId: "" } });
    await waitFor(() => expect(vista.result.current).toMatchObject({ status: "ready", total: 25, siguienteCursor: "legacy:20" }));
    expect((vista.result.current as any).informes).toHaveLength(20);
    act(() => vista.result.current.cargarMas());
    await waitFor(() => expect((vista.result.current as any).informes).toHaveLength(25));
    vista.rerender({ contratoId: "campana-a" });
    await waitFor(() => expect(vista.result.current).toMatchObject({ status: "ready", total: 5, siguienteCursor: null }));
    expect(m.llamar).toHaveBeenCalledTimes(1);
  });

});
