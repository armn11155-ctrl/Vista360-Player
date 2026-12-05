
/** Retira solo declaraciones idénticas que otra regla posterior ya
 * garantiza. Conserva orden, valores alternativos, !important y cada
 * contexto condicional; no fusiona selectores ni mueve declaraciones.
 */
/** @param {import("postcss").Root} root */
export function compactarCss(root) {
  /** @param {import("postcss").Container} contenedor */
  function compactar(contenedor) {
    const posteriores = new Map();
    for (const nodo of [...(contenedor.nodes ?? [])].reverse()) {
      if (nodo.type === "atrule") {
        if (nodo.nodes && !/keyframes$/i.test(nodo.name)) compactar(nodo);
        continue;
      }
      if (nodo.type !== "rule") continue;
      // El anidamiento puede cambiar el contexto de &; se conserva entero.
      if (nodo.nodes.some((hijo) => hijo.type !== "decl" && hijo.type !== "comment")) continue;
      const conocidas = posteriores.get(nodo.selector) ?? new Set();
      for (const declaracion of [...nodo.nodes].reverse()) {
        if (declaracion.type !== "decl") continue;
        const clave = JSON.stringify([declaracion.prop, declaracion.value, Boolean(declaracion.important)]);
        if (conocidas.has(clave)) declaracion.remove();
        else conocidas.add(clave);
      }
      posteriores.set(nodo.selector, conocidas);
      if (!nodo.nodes.some((hijo) => hijo.type !== "comment")) nodo.remove();
    }
  }
  compactar(root);
}
