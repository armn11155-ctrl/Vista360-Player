import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ db: {} as any, listar: vi.fn(), firmar: vi.fn(), cuenta: { uid: "u1", role: "cliente", clienteId: "cliente-1" } }));
vi.mock("firebase-functions/v2/https", () => ({
  onCall: (...args: any[]) => args.at(-1),
  HttpsError: class extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code; } },
}));
vi.mock("firebase-admin/app", () => ({ getApps: () => [{}], initializeApp: vi.fn() }));
vi.mock("firebase-admin/firestore", () => ({ getFirestore: () => m.db, FieldValue: {} }));
vi.mock("../src/cuentaPortal.js", () => ({ exigirCuentaActiva: () => Promise.resolve(m.cuenta) }));
vi.mock("../src/limitador.js", () => ({ exigirRitmo: vi.fn() }));
vi.mock("../src/r2Storage.js", () => ({ R2_SECRETS: [], firmarLecturaR2: m.firmar, listarObjetosR2: m.listar }));
import { listarReportesCliente } from "../src/listarReportesCliente";
const ejecutar = listarReportesCliente as unknown as (r: any) => Promise<any>;

beforeEach(() => {
  vi.clearAllMocks();
  const metadata = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, "0")}`, { contrato_id: i < 5 ? "campana-a" : "campana-b" }]));
  m.db = { doc: (path: string) => ({ path }), getAll: vi.fn(async (...refs: any[]) => refs.map(() => ({ exists: true, data: () => ({ completo: true, informes: metadata }) }))) };
  const objetos = [
    ...Array.from({ length: 25 }, (_, i) => ({ Key: `clientes/cliente-1/reportes/2026-12/${String(i + 1).padStart(2, "0")}/reporte-digital.pdf`, Size: 1000 })),
    { Key: "clientes/cliente-1/reportes/2025-01/reporte-digital.pdf", Size: 1000 },
  ];
  m.listar.mockImplementation(async ({ prefix }: any) => ({ Contents: objetos.filter((o) => o.Key.startsWith(prefix)), IsTruncated: false }));
  m.firmar.mockResolvedValue("https://archivo.example/privado");
});

describe("historial de reportes acotado", () => {
  it("consulta el prefijo del período y firma solo 20 documentos de la primera página", async () => {
    const res = await ejecutar({ data: { clienteId: "cliente-1", paginar: true, anio: "2026", mes: "12" } });
    expect(m.listar).toHaveBeenCalledWith({ prefix: "clientes/cliente-1/reportes/2026-12/", continuationToken: undefined });
    expect(res.total).toBe(25);
    expect(res.informes).toHaveLength(20);
    expect(m.firmar).toHaveBeenCalledTimes(20);
    expect(res.siguienteCursor).toBe("2026-12-06");
    expect(m.db.getAll).toHaveBeenCalledWith({ path: "agregados/informes-cliente-1-2026" });
  });

  it("la segunda página no repite documentos y termina el historial", async () => {
    const res = await ejecutar({ data: { clienteId: "cliente-1", paginar: true, anio: "2026", cursor: "2026-12-06" } });
    expect(res.informes.map((r: any) => r.dia)).toEqual(["05", "04", "03", "02", "01"]);
    expect(res.siguienteCursor).toBeNull();
    expect(m.firmar).toHaveBeenCalledTimes(5);
  });

  it("filtra por campaña antes de cortar la página", async () => {
    const res = await ejecutar({ data: { clienteId: "cliente-1", paginar: true, anio: "2026", contratoId: "campana-a" } });
    expect(res.total).toBe(5);
    expect(res.informes).toHaveLength(5);
    expect(res.informes.every((i: any) => i.contratoId === "campana-a")).toBe(true);
  });

  it("conserva el historial completo para versiones anteriores", async () => {
    const res = await ejecutar({ data: { clienteId: "cliente-1" } });
    expect(res.informes).toHaveLength(26);
    expect(res.siguienteCursor).toBeNull();
  });

  it("consultar un mes no marca como completo todo el año", async () => {
    const set = vi.fn().mockResolvedValue(undefined);
    m.db.doc = (path: string) => ({ path, set });
    m.db.getAll.mockImplementation(async (...refs: any[]) => refs.map((ref) => ref.path.startsWith("agregados/")
      ? { exists: false, data: () => undefined }
      : { exists: true, data: () => ({ contrato_id: "campana-a" }) }));
    const res = await ejecutar({ data: { clienteId: "cliente-1", paginar: true, anio: "2026", mes: "12" } });
    expect(res.informes).toHaveLength(20);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ completo: false }), { merge: true });
  });

  it("reutiliza los metadatos de un mes parcialmente migrado sin volver a escribirlos", async () => {
    const set = vi.fn();
    m.db.doc = (path: string) => ({ path, set });
    const metadata = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, "0")}`, { contrato_id: "campana-a" }]));
    m.db.getAll.mockImplementation(async (...refs: any[]) => refs.map(() => ({ exists: true, data: () => ({ completo: false, informes: metadata }) })));
    const res = await ejecutar({ data: { clienteId: "cliente-1", paginar: true, anio: "2026", mes: "12" } });
    expect(res.informes.every((i: any) => i.contratoId === "campana-a")).toBe(true);
    expect(m.db.getAll).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
  });

  it("rechaza un período inválido y una cuenta ajena sin listar archivos", async () => {
    await expect(ejecutar({ data: { clienteId: "cliente-1", paginar: true, anio: "../2026" } })).rejects.toMatchObject({ code: "invalid-argument" });
    await expect(ejecutar({ data: { clienteId: "cliente-ajeno", paginar: true, anio: "2026" } })).rejects.toMatchObject({ code: "permission-denied" });
    expect(m.listar).not.toHaveBeenCalled();
  });
});
