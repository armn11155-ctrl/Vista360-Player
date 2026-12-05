import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import { compactarCss } from "../../scripts/compactar-css.mjs";

const compactar = (css: string) => { const root = parse(css); compactarCss(root); return root.toString(); };

describe("compresión de la cascada CSS", () => {
  it("retira la declaración anterior idéntica sin mover la posterior", () => {
    expect(compactar('.a{color:red;padding:2px}.b{color:blue}.a{color:red}')).toBe('.a{padding:2px}.b{color:blue}.a{color:red}');
  });
  it("conserva valores alternativos para navegadores y distintas prioridades", () => {
    const css = '.a{color:red!important;color:light-dark(white,black)}.a{color:red}';
    expect(compactar(css)).toBe(css);
  });
  it("conserva reglas de otros tamaños de pantalla y de animaciones", () => {
    const css = '.a{color:red}@media(max-width:600px){.a{color:red}}@keyframes x{0%{opacity:0}100%{opacity:0}}';
    expect(compactar(css)).toBe(css);
  });
});
