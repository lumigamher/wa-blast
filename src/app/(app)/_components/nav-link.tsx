"use client";

import { ChevronDownIcon, LockIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";

const AllHrefsContext = createContext<string[]>([]);

export function NavGroup({
  hrefs,
  children,
}: {
  hrefs: string[];
  children: React.ReactNode;
}) {
  return (
    <AllHrefsContext.Provider value={hrefs}>
      {children}
    </AllHrefsContext.Provider>
  );
}

export function NavLink({
  href,
  icon,
  label,
  locked,
}: {
  href: string;
  icon: React.ReactNode;
  label: string;
  locked?: boolean;
}) {
  const path = usePathname();
  const allHrefs = useContext(AllHrefsContext);

  const active = isBestMatch(path, href, allHrefs);

  const linkHref = locked ? href.replace(/^\/([^/]+)/, "/facturacion?upgrade=$1") : href;
  const title = locked ? "Disponible en plan superior" : undefined;

  return (
    <Link
      href={linkHref}
      className={cn(
        "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-all duration-150",
        locked
          ? "opacity-60 text-sidebar-foreground/60 hover:bg-accent/40"
          : active
            ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium shadow-sm"
            : "text-sidebar-foreground/80 hover:bg-accent/40 hover:text-sidebar-foreground",
      )}
      title={title}
      aria-current={active && !locked ? "page" : undefined}
      aria-label={title ? `${label} - ${title}` : undefined}
    >
      <span className={cn("transition-transform", active && !locked && "scale-110")}>
        {icon}
      </span>
      <span className="flex-1">{label}</span>
      {locked && <LockIcon className="size-3 shrink-0" />}
    </Link>
  );
}

function hrefIsActive(path: string, href: string): boolean {
  if (href === "/") return path === "/";
  return path === href || path.startsWith(href + "/");
}

/** El enlace es el activo: coincide con la ruta y ningún otro enlace del menú coincide mejor (más largo). */
function isBestMatch(path: string, href: string, allHrefs: string[]): boolean {
  if (!hrefIsActive(path, href)) return false;
  if (path === href) return true;
  return !allHrefs.some((other) => other !== href && other.length > href.length && hrefIsActive(path, other));
}

export function NavSection({
  label,
  children,
  hrefs,
  defaultOpen = false,
}: {
  label: string;
  children: React.ReactNode;
  /** Rutas de la sección. Desde un Server Component los hijos llegan serializados y no se pueden leer. */
  hrefs?: string[];
  defaultOpen?: boolean;
}) {
  const path = usePathname();
  const panelId = useId();
  const storageKey = `nav-section-${label}`;
  const allHrefs = useContext(AllHrefsContext);
  const hasActive = (hrefs ?? extractChildHrefs(children)).some((href) => isBestMatch(path, href, allHrefs));

  // El primer render solo depende de la ruta (igual en servidor y cliente): la sección
  // con la ruta activa arranca abierta. localStorage se lee después, en un efecto.
  const [isOpen, setIsOpen] = useState(hasActive || defaultOpen);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      if (stored !== null && !hasActive) setIsOpen(stored === "true");
    } catch {
      // sin localStorage (modo privado): se queda con el valor por defecto
    }
    // solo al montar
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Al navegar a una ruta de esta sección, se abre.
  useEffect(() => {
    if (hasActive) setIsOpen(true);
  }, [hasActive, path]);

  const toggleOpen = () => {
    const next = !isOpen;
    setIsOpen(next);
    try {
      localStorage.setItem(storageKey, String(next));
    } catch {
      // ignorar
    }
  };

  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={toggleOpen}
        className={cn(
          "w-full flex items-center justify-between gap-2 rounded-md px-3 py-2 text-[10px] font-semibold uppercase tracking-wider transition-colors duration-150",
          "text-sidebar-foreground/60 hover:text-sidebar-foreground hover:bg-accent/30",
        )}
        aria-expanded={isOpen}
        aria-controls={panelId}
      >
        <span>{label}</span>
        <ChevronDownIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 transition-transform duration-200 motion-reduce:transition-none",
            isOpen && "rotate-180",
          )}
        />
      </button>

      {/* inert: los enlaces de una sección colapsada no entran en el tabulado ni en lectores de pantalla */}
      <div
        id={panelId}
        inert={!isOpen}
        className={cn(
          "overflow-hidden transition-all duration-200 motion-reduce:transition-none",
          isOpen ? "max-h-96 opacity-100" : "max-h-0 opacity-0",
        )}
      >
        <div className="space-y-0.5">{children}</div>
      </div>
    </div>
  );
}

// Helper to extract hrefs from NavLink children
function extractChildHrefs(children: React.ReactNode): string[] {
  const hrefs: string[] = [];

  const traverse = (node: React.ReactNode): void => {
    if (!node) return;

    if (Array.isArray(node)) {
      node.forEach(traverse);
    } else if (typeof node === "object" && node !== null && "props" in node) {
      const props = node.props as Record<string, unknown>;
      if (typeof props.href === "string") {
        hrefs.push(props.href);
      }
      if (props.children !== undefined) {
        traverse(props.children as React.ReactNode);
      }
    }
  };

  traverse(children);
  return hrefs;
}
