"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { XIcon } from "lucide-react";

const FOCUSABLE =
  'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Panel lateral que muestra el detalle de un pedido sobre el tablero. */
export function OrderSheet({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const panelRef = useRef<HTMLDivElement>(null);
  // En navegación suave el slot paralelo retiene su contenido: el sheet solo
  // es visible mientras la URL sea /pedidos/<id>.
  const isOpen = /^\/pedidos\/.+/.test(pathname);
  const close = () => router.push("/pedidos", { scroll: false });

  useEffect(() => {
    if (!isOpen) return;
    // Quién tenía el foco al abrir (la card del pedido): a ese elemento vuelve al cerrar.
    const origen = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      // Tab atrapado dentro del panel.
      const items = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (items.length === 0) {
        e.preventDefault();
        panelRef.current.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const activo = document.activeElement;
      if (e.shiftKey && (activo === first || activo === panelRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && activo === last) {
        e.preventDefault();
        first.focus();
      } else if (!panelRef.current.contains(activo)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      if (origen?.isConnected) origen.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-40">
      <button
        type="button"
        aria-label="Cerrar detalle"
        tabIndex={-1}
        className="absolute inset-0 bg-black/30"
        onClick={close}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="order-sheet-title"
        tabIndex={-1}
        className="absolute inset-y-0 right-0 flex w-full max-w-[480px] flex-col overflow-hidden border-l bg-background shadow-2xl outline-none md:my-3 md:mr-3 md:h-auto md:rounded-lg md:border"
      >
        <button
          type="button"
          onClick={close}
          aria-label="Cerrar detalle"
          className="absolute right-3 top-3 z-10 flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          <XIcon className="size-4" />
        </button>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
