import { onCall } from "firebase-functions/v2/https";
import { exigirGerente } from "./cuentaPortal.js";
import { getApps, initializeApp } from "firebase-admin/app";
import { PAPELERA_PREFIJO, R2_SECRETS, listarObjetosR2, r2Bucket } from "./r2Storage.js";

if (getApps().length === 0) {
  initializeApp();
}

/**
 * Devuelve cuánto espacio ocupa en total el bucket de R2 (fotos,
 * avatares, reportes, facturas, todo junto) — solo para el admin, se
 * muestra como referencia en el selector de clientes. Recorre todos
 * los objetos con ListObjectsV2 (pagina de a 1000) y suma el tamaño.
 * Para el tamaño actual del bucket es instantáneo; si algún día crece
 * mucho, convendría cachear el resultado en vez de recalcularlo cada
 * vez que se abre la pantalla.
 */
export const obtenerEspacioR2 = onCall(
  // Lista el bucket entero de a 1000 objetos para sumar tamanos.
  { secrets: R2_SECRETS, timeoutSeconds: 300 },
  async (request) => {
  await exigirGerente(request, "Solo la cuenta admin puede ver esto.");

  const bucket = r2Bucket();
  let totalBytes = 0;
  let totalObjetos = 0;
  let continuationToken: string | undefined;
  let paginas = 0;
  const muestra: { key: string; size: number }[] = [];
  // El desglose reutiliza el listado existente: no abre otra consulta.
  const porTipo = ["Reportes", "Fotos de campañas", "Facturas", "Avatares", "Papelera", "Otros"]
    .map((nombre) => ({ nombre, bytes: 0, objetos: 0 }));

  do {
    const resultado = await listarObjetosR2({ continuationToken });
    paginas += 1;
    for (const obj of resultado.Contents ?? []) {
      totalBytes += obj.Size ?? 0;
      totalObjetos += 1;
      const key = obj.Key ?? "";
      const indice = key.startsWith(PAPELERA_PREFIJO) ? 4
        : key.startsWith("clientes/") && key.includes("/reportes/") ? 0
        : key.startsWith("vista360/campanas/") ? 1
        : key.startsWith("vista360/facturas/") ? 2
        : key.startsWith("vista360/avatares/") ? 3 : 5;
      porTipo[indice]!.bytes += obj.Size ?? 0;
      porTipo[indice]!.objetos += 1;
      if (muestra.length < 30 && obj.Key) {
        muestra.push({ key: obj.Key, size: obj.Size ?? 0 });
      }
    }
    continuationToken = resultado.IsTruncated ? resultado.NextContinuationToken : undefined;
  } while (continuationToken);

  // Temporal: devolvemos el bucket/detalle usado para poder comparar
  // contra lo que se ve en el dashboard de Cloudflare y encontrar por
  // qué no coincide.
  return { totalBytes, totalObjetos, bucket, paginas, muestra, porTipo };
});
