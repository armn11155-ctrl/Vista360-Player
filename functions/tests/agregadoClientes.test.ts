import { describe, expect, it, vi } from "vitest";
import { actualizarClienteEnAgregado } from "../src/agregadoClientes";

function consulta(path: string, filtros: any[] = []): any {
  return { path, filtros, where: (...f: any[]) => consulta(path, [...filtros, f]), limit: () => consulta(path, filtros) };
}

describe("actualización acotada del selector", () => {
  it("actualiza su parte y avisa a la cabecera sin consultar otros clientes", async () => {
    const fila = { id: "c1", empresa: "Anterior", archived: false, avatarUrl: "", avatarKey: "", contacto: "", campanasActivas: 0 };
    const leer = vi.fn(async (ref: any): Promise<any> => {
      if (ref.path === "clientes/c1") return { exists: true, data: () => ({ empresa: "Nueva" }) };
      if (ref.path === "agregados") return { docs: [{ id: "clientes-1", ref: { path: "agregados/clientes-1" }, data: () => ({ clientes: [fila, { ...fila, id: "c2", empresa: "Intacta" }] }) }] };
      if (ref.path === "contratos") return { docs: [
        { data: () => ({ inicio: "2020-01-01" }) },
        { data: () => ({ inicio: "2090-01-01" }) },
        { data: () => ({ inicio: "2020-01-01", deleted: true }) },
      ] };
      if (ref.path === "agregados/clientes-0") return { exists: true, ref };
      throw new Error(`Lectura inesperada: ${ref.path}`);
    });
    const update = vi.fn();
    const collection = vi.fn((path: string) => consulta(path));
    const db = { doc: (path: string) => ({ path }), collection, runTransaction: (fn: any) => fn({ get: leer, update }) } as any;
    await actualizarClienteEnAgregado(db, "c1");
    expect(collection.mock.calls.map(([path]) => path)).toEqual(["agregados", "contratos"]);
    expect(update).toHaveBeenCalledTimes(2);
    const filas = update.mock.calls[0][1].clientes;
    expect(filas[0]).toMatchObject({ id: "c1", empresa: "Nueva", campanasActivas: 1 });
    expect(filas[1]).toMatchObject({ id: "c2", empresa: "Intacta" });
    expect(update.mock.calls[1][0].path).toBe("agregados/clientes-0");
  });

  it("no escribe ni despierta listeners cuando el resumen ya coincide", async () => {
    const fila = { id: "c1", empresa: "Igual", archived: false, avatarUrl: "", avatarKey: "", contacto: "", campanasActivas: 0 };
    const update = vi.fn();
    const db = { doc: (path: string) => ({ path }), collection: (path: string) => consulta(path), runTransaction: (fn: any) => fn({
      update,
      get: async (ref: any) => ref.path === "clientes/c1" ? { exists: true, data: () => ({ empresa: "Igual" }) }
        : ref.path === "agregados" ? { docs: [{ id: "clientes-0", ref: {}, data: () => ({ clientes: [fila] }) }] }
        : { docs: [] },
    }) } as any;
    await actualizarClienteEnAgregado(db, "c1");
    expect(update).not.toHaveBeenCalled();
  });
});
