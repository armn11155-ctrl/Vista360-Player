import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class { send = m.send; },
  DeleteObjectCommand: class { input: any; constructor(input: any) { this.input = input; } },
}));
import { eliminarTemporalReporteR2 } from "../src/r2Storage";

beforeEach(() => {
  m.send.mockReset().mockResolvedValue({});
  for (const name of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]) vi.stubEnv(name, "fixture");
});
afterEach(() => vi.unstubAllEnvs());

describe("retirada de copias temporales", () => {
  it("elimina la copia de trabajo sin copiarla a la papelera", async () => {
    const key = "vista360/campanas/tmp-reportes/fixture.webp";
    await eliminarTemporalReporteR2(key);
    expect(m.send).toHaveBeenCalledTimes(1);
    expect(m.send.mock.calls[0][0].input).toEqual({ Bucket: "fixture", Key: key });
  });
  it.each(["vista360/campanas/permanente.webp", "vista360/facturas/factura.pdf", "clientes/cliente-1/reportes/2026-12/01/reporte-digital.pdf", "vista360/campanas/tmp-reportes/../permanente.webp"])("rechaza archivos fuera del área temporal: %s", async (key) => {
    await expect(eliminarTemporalReporteR2(key)).rejects.toMatchObject({ code: "invalid-argument" });
    expect(m.send).not.toHaveBeenCalled();
  });
});
