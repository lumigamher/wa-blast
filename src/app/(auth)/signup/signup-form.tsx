"use client";

import { useState } from "react";
import Link from "next/link";
import { MailCheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth/client";
import { authErrorMessage } from "@/lib/auth/error-messages";
import { loginHref, nextOrPanel } from "@/lib/auth/next-url";

export function SignupForm({ next, signupDisabled }: { next: string | null; signupDisabled: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    // callbackURL: al verificar el correo se entra directo a donde ibas (el panel
    // o la invitación que te mandaron).
    const res = await authClient.signUp.email({ email, password, name, callbackURL: nextOrPanel(next) });
    setLoading(false);
    if (res.error) {
      setError(authErrorMessage(res.error, "No se pudo crear la cuenta. Intenta de nuevo."));
      return;
    }
    setDone(true);
  }

  if (done) {
    return (
      <div className="space-y-3 text-center">
        <MailCheckIcon className="mx-auto size-10 text-emerald-600" />
        <h1 className="text-xl font-semibold">Revisa tu correo</h1>
        <p className="text-sm text-muted-foreground">
          Te enviamos un enlace de verificación a <b>{email}</b>. Ábrelo para activar tu cuenta.
        </p>
        <Link href={loginHref(next)} className="inline-block text-sm text-primary hover:underline">
          Volver a iniciar sesión
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="space-y-1.5">
        <h1 className="text-xl font-semibold tracking-tight">Crear cuenta</h1>
        <p className="text-sm text-muted-foreground">
          {signupDisabled
            ? "El registro está cerrado: solo puedes crear tu cuenta con el correo al que te enviaron una invitación."
            : "Te enviaremos un correo para verificar tu identidad."}
        </p>
      </div>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="name">Tu nombre</Label>
          <Input id="name" required autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="email">Correo</Label>
          <Input id="email" required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">Contraseña (mín. 8)</Label>
          <PasswordInput
            id="password"
            required
            minLength={8}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={loading} className="w-full">
        {loading ? "Creando…" : "Crear cuenta"}
      </Button>
      <p className="text-center text-sm">
        ¿Ya tienes cuenta?{" "}
        <Link href={loginHref(next)} className="text-primary hover:underline">
          Iniciar sesión
        </Link>
      </p>
    </form>
  );
}
