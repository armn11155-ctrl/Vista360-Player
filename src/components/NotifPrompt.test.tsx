import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import NotifPrompt from "./NotifPrompt";

it.each(["ofrecer", "bloqueado", "error"] as const)("permite continuar sin conceder notificaciones (%s)", (estadoPush) => {
  const onClose = vi.fn();
  const activarPush = vi.fn();
  const target = document.createElement("button");
  const vista = render(<NotifPrompt targetRef={{ current: target }} estadoPush={estadoPush} errorPush="" activarPush={activarPush} onClose={onClose} />);
  fireEvent.click(screen.getByRole("button", { name: "Ahora no" }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(activarPush).not.toHaveBeenCalled();
  vista.unmount();
});

describe("salida por teclado", () => {
  it("Escape cierra la ayuda", () => {
    const onClose = vi.fn();
    render(<NotifPrompt targetRef={{ current: document.createElement("button") }} estadoPush="ofrecer" errorPush="" activarPush={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
