import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ db: {} as any, cuenta: { uid: "u1", role: "cliente", clienteId: "cliente-1" }, firmar: vi.fn() }));
vi.mock("firebase-functions/v2/https", () => ({ onCall: (...args: any[]) => args.at(-1), HttpsError: class extends Error {} }));
vi.mock("firebase-admin/app", () => ({ getApps: () => [{}], initializeApp: vi.fn() }));
vi.mock("firebase-admin/firestore", () => ({ getFirestore: () => m.db }));
vi.mock("../src/cuentaPortal.js", () => ({ exigirCuentaActiva: () => Promise.resolve(m.cuenta) }));
vi.mock("../src/limitador.js", () => ({ exigirRitmo: vi.fn() }));
vi.mock("../src/r2Storage.js", () => ({ R2_SECRETS: [], esKeyValida: () => true, firmarLecturaR2: m.firmar }));
import { firmarUrlsR2 } from "../src/firmarUrlsR2";
const ejecutar = firmarUrlsR2 as unknown as (r: any) => Promise<any>;

beforeEach(() => { vi.clearAllMocks(); m.cuenta.role = "cliente"; m.firmar.mockResolvedValue("https://archivo.example/privado"); });

describe("autorización de fotos con lectura agregada", () => {
  it("firma solo las fotos propias con una lectura y sin consultar contratos", async () => {
    const get = vi.fn().mockResolvedValue({ exists: true, data: () => ({ contratos: [
      { imagenCampaniaUrl: "vista360/campanas/propia.webp", fotos_campania: [{ url: "vista360/campanas/foto.webp", thumbKey: "vista360/campanas/mini.webp" }] },
      { deleted: true, imagenCampaniaUrl: "vista360/campanas/borrada.webp" },
    ] }) });
    m.db = { doc: vi.fn(() => ({ get })), collection: vi.fn() };
    const res = await ejecutar({ data: { keys: ["vista360/campanas/propia.webp", "vista360/campanas/mini.webp", "vista360/campanas/ajena.webp", "vista360/campanas/borrada.webp"] } });
    expect(get).toHaveBeenCalledTimes(1);
    expect(m.db.doc).toHaveBeenCalledWith("agregados/cliente-cliente-1");
    expect(m.db.collection).not.toHaveBeenCalled();
    expect(res.urls.map((u: any) => u.key)).toEqual(["vista360/campanas/propia.webp", "vista360/campanas/mini.webp"]);
  });

  it("mantiene el filtro de pertenencia si el proyecto todavía no tiene resumen", async () => {
    const get = vi.fn().mockResolvedValue({ docs: [{ data: () => ({ imagenCampaniaUrl: "vista360/campanas/propia.webp" }) }] });
    const where = vi.fn(() => ({ get }));
    m.db = { doc: () => ({ get: async () => ({ exists: false, data: () => undefined }) }), collection: vi.fn(() => ({ where })) };
    const res = await ejecutar({ data: { keys: ["vista360/campanas/propia.webp", "vista360/campanas/ajena.webp"] } });
    expect(where).toHaveBeenCalledWith("cliente_id", "==", "cliente-1");
    expect(res.urls).toHaveLength(1);
  });

  it("un resumen vacío no cae a una consulta de historial", async () => {
    m.db = { doc: () => ({ get: async () => ({ exists: true, data: () => ({ contratos: [] }) }) }), collection: vi.fn() };
    const res = await ejecutar({ data: { keys: ["vista360/campanas/ajena.webp"] } });
    expect(res.urls).toEqual([]);
    expect(m.db.collection).not.toHaveBeenCalled();
  });
});
