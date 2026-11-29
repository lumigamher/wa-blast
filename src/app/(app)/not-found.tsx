import Link from "next/link";
import { CompassIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

export default function AppNotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
      <CompassIcon className="size-10 text-muted-foreground" aria-hidden="true" />
      <h1 className="text-lg font-semibold">No encontramos esta página</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        El enlace puede estar mal escrito o el contenido ya no existe.
      </p>
      <Link href="/panel" className={buttonVariants({ size: "sm" })}>
        Volver al inicio
      </Link>
    </div>
  );
}
