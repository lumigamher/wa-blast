import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center bg-muted/30 p-6">
      <div className="w-full max-w-sm space-y-3 rounded-lg border bg-background p-6 text-center shadow-sm">
        <p className="text-sm font-medium text-muted-foreground">Error 404</p>
        <h1 className="text-xl font-semibold tracking-tight">No encontramos esta página</h1>
        <p className="text-sm text-muted-foreground">
          El enlace puede estar mal escrito o el contenido ya no existe.
        </p>
        <Link href="/panel" className={buttonVariants({ size: "sm" })}>
          Ir a Lula
        </Link>
      </div>
    </main>
  );
}
