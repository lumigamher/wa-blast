import Link from "next/link";

export const metadata = { title: "Verificación de correo · Lula" };

export default function VerifyPage() {
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">Verificación de correo</h1>
      <p className="text-sm">
        Si acabas de abrir el enlace de verificación, ya puedes{" "}
        <Link href="/login" className="underline">
          iniciar sesión
        </Link>
        .
      </p>
      <p className="text-sm text-muted-foreground">
        Si el enlace venció, inicia sesión con tu correo y pide uno nuevo con «Reenviar correo de verificación».
      </p>
    </div>
  );
}
