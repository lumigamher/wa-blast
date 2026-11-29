"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertCircleIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { crearPlantillasTiendaAction, type CrearPlantillasTiendaResult } from "../../actions";
import type { EstadoPlantilla } from "@/lib/tienda/plantillas";

const ETIQUETA: Record<EstadoPlantilla["estado"], string> = {
  APPROVED: "Aprobada",
  PENDING: "Pendiente",
  REJECTED: "Rechazada",
  PAUSED: "Pausada",
  falta: "Falta",
};

export function PlantillasTienda({
  estados,
  sinCredenciales,
  errorConsulta,
}: {
  estados: EstadoPlantilla[];
  sinCredenciales: boolean;
  errorConsulta: string | null;
}) {
  const router = useRouter();
  const [pendiente, startTransition] = useTransition();
  const [resultado, setResultado] = useState<CrearPlantillasTiendaResult | null>(null);
  const hayFaltantes = estados.some((e) => e.estado === "falta");

  function crear() {
    startTransition(async () => {
      setResultado(await crearPlantillasTiendaAction());
      router.refresh();
    });
  }

  if (sinCredenciales) {
    return <p className="text-sm text-muted-foreground">Guarda las credenciales de Meta para ver el estado.</p>;
  }

  return (
    <div className="space-y-3">
      {errorConsulta && (
        <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900 dark:border-red-600 dark:bg-red-900/10 dark:text-red-100">
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
          <span>{errorConsulta}</span>
        </div>
      )}

      <ul className="divide-y rounded-lg border text-sm">
        {estados.map((e) => (
          <li key={e.nombre} className="flex items-center justify-between gap-3 px-3 py-2">
            <code className="text-xs">{e.nombre}</code>
            <span className={e.estado === "falta" || e.estado === "REJECTED" ? "text-amber-700" : "text-muted-foreground"}>
              {ETIQUETA[e.estado]}
            </span>
          </li>
        ))}
      </ul>

      <div className="flex justify-end">
        <Button type="button" onClick={crear} disabled={pendiente || !hayFaltantes}>
          {pendiente ? (
            <>
              <Loader2Icon className="mr-2 size-4 animate-spin" /> Creando...
            </>
          ) : (
            "Crear las que faltan"
          )}
        </Button>
      </div>

      {resultado && !resultado.ok && (
        <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900 dark:border-red-600 dark:bg-red-900/10 dark:text-red-100">
          {resultado.error}
        </p>
      )}
      {resultado?.ok && (
        <div className="space-y-1 text-xs">
          {resultado.creadas.length > 0 && (
            <p className="text-muted-foreground">Enviadas a Meta: {resultado.creadas.join(", ")}</p>
          )}
          {resultado.errores.map((x) => (
            <p key={x.nombre} className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-900 dark:border-red-600 dark:bg-red-900/10 dark:text-red-100">
              <b>{x.nombre}:</b> {x.error}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
