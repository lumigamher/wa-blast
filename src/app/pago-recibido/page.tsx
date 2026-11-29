export const metadata = { title: "Pago recibido" };

export default function PagoRecibidoPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-2xl font-semibold">Recibimos tu pago</h1>
      <p className="text-muted-foreground">Te escribimos por WhatsApp para confirmar.</p>
    </main>
  );
}
