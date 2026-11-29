"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth/client";
import { EMAIL_NOT_VERIFIED_CODE, authErrorMessage } from "@/lib/auth/error-messages";
import { nextOrPanel } from "@/lib/auth/next-url";

export function LoginForm({ next, signupDisabled }: { next: string | null; signupDisabled: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [resending, setResending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const suffix = next ? `?next=${encodeURIComponent(next)}` : "";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setUnverified(false);
    setLoading(true);
    const res = await authClient.signIn.email({ email, password });
    setLoading(false);
    if (res.error) {
      setUnverified(res.error.code === EMAIL_NOT_VERIFIED_CODE);
      setError(authErrorMessage(res.error, "No se pudo iniciar sesión. Intenta de nuevo."));
      return;
    }
    router.push(nextOrPanel(next));
    router.refresh();
  }

  async function resend() {
    setResending(true);
    setNotice(null);
    const res = await authClient.sendVerificationEmail({ email, callbackURL: nextOrPanel(next) });
    setResending(false);
    if (res.error) {
      setError(authErrorMessage(res.error, "No pudimos reenviar el correo. Intenta en un momento."));
      return;
    }
    setError(null);
    setUnverified(false);
    setNotice("Te reenviamos el correo de verificación. Revisa tu bandeja.");
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="space-y-1.5">
        <h1 className="text-xl font-semibold tracking-tight">Iniciar sesión</h1>
        <p className="text-sm text-muted-foreground">Entra a tu panel de Lula.</p>
      </div>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="email">Correo</Label>
          <Input id="email" required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">Contraseña</Label>
          <PasswordInput
            id="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
      </div>
      {error && (
        <div role="alert" className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <p>{error}</p>
          {unverified && (
            <button
              type="button"
              onClick={resend}
              disabled={resending || !email}
              className="font-medium underline underline-offset-2 disabled:opacity-60"
            >
              {resending ? "Reenviando…" : "Reenviar correo de verificación"}
            </button>
          )}
        </div>
      )}
      {notice && (
        <p role="status" className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </p>
      )}
      <Button type="submit" disabled={loading} className="w-full">
        {loading ? "Entrando…" : "Iniciar sesión"}
      </Button>
      <div className={`flex text-sm ${signupDisabled ? "justify-end" : "justify-between"}`}>
        {!signupDisabled && (
          <Link href={`/signup${suffix}`} className="text-primary hover:underline">
            Crear cuenta
          </Link>
        )}
        <Link href="/reset-password" className="text-muted-foreground hover:underline">
          ¿Olvidaste tu contraseña?
        </Link>
      </div>
    </form>
  );
}
