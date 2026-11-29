import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { nextCookies } from "better-auth/next-js";
import { APIError } from "better-auth/api";
import { db } from "@/lib/db/client";
import { env } from "@/lib/env";
import { sendEmail } from "@/lib/email/resend";
import { emailWithButton, escapeHtml } from "@/lib/email/templates";
import {
  ALREADY_MEMBER,
  SIGNUP_DISABLED,
  createOrgForNewUser,
  isSignupAllowed,
  settleInvitationIfAlreadyMember,
} from "./hooks";

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "sqlite" }),
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    sendResetPassword: async ({ user, url }) => {
      await sendEmail(
        user.email,
        "Restablece tu contraseña de Lula",
        emailWithButton({
          heading: "Restablece tu contraseña",
          bodyHtml: "Recibimos una solicitud para cambiar la contraseña de tu cuenta de Lula. El enlace vence en una hora.",
          buttonLabel: "Cambiar mi contraseña",
          url,
          footer: "Si no pediste este cambio, ignora este correo: tu contraseña sigue igual.",
        }),
      );
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmail(
        user.email,
        "Verifica tu correo de Lula",
        emailWithButton({
          heading: "Te damos la bienvenida a Lula",
          bodyHtml: "Confirma tu correo para activar tu cuenta y entrar a tu panel.",
          buttonLabel: "Verificar mi correo",
          url,
          footer: "Si no creaste una cuenta en Lula, ignora este correo.",
        }),
      );
    },
  },
  plugins: [
    organization({
      // Las orgs se crean solo en el alta (createOrgForNewUser, que también crea
      // organization_settings). Crearlas por la API dejaría una org sin settings y
      // toda la app fallaría con ella; no hay UI para crear organizaciones.
      allowUserToCreateOrganization: false,
      creatorRole: "owner",
      organizationHooks: {
        // Ya miembro: se marca la invitación aceptada y se corta con un código
        // propio (la página lo trata como éxito) en vez del 500 del índice único.
        async beforeAcceptInvitation({ invitation, user }) {
          const settled = await settleInvitationIfAlreadyMember(db, {
            invitationId: invitation.id,
            organizationId: invitation.organizationId,
            userId: user.id,
          });
          if (settled) {
            throw new APIError("CONFLICT", {
              message: "Ya eres miembro de esta organización.",
              code: ALREADY_MEMBER,
              organizationId: invitation.organizationId,
            });
          }
        },
      },
      async sendInvitationEmail(data) {
        const url = `${env.BETTER_AUTH_URL}/aceptar-invitacion/${data.id}`;
        const inviter = escapeHtml(data.inviter.user.name ?? data.inviter.user.email);
        const orgName = escapeHtml(data.organization.name);
        await sendEmail(
          data.email,
          `Te invitaron a ${data.organization.name} en Lula`,
          emailWithButton({
            heading: "Tienes una invitación",
            bodyHtml: `${inviter} te invitó a unirte a <b>${orgName}</b> en Lula.`,
            buttonLabel: "Aceptar invitación",
            url,
            footer: "Si no tienes cuenta, créala primero con este mismo correo y vuelve a abrir el enlace.",
          }),
        );
      },
    }),
    nextCookies(),
  ],
  databaseHooks: {
    user: {
      create: {
        // DISABLE_SIGNUP cierra el registro público pero deja entrar a los invitados.
        before: async (u) => {
          if (!(await isSignupAllowed(db, u.email, env.DISABLE_SIGNUP))) {
            throw new APIError("FORBIDDEN", {
              message: "El registro está cerrado.",
              code: SIGNUP_DISABLED,
            });
          }
        },
        after: async (user) => {
          await createOrgForNewUser(db, user);
        },
      },
    },
  },
});

export type Session = typeof auth.$Infer.Session;
