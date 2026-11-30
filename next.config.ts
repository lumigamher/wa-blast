import type { NextConfig } from "next";
import { buildCsp } from "./src/lib/security/csp";

const nextConfig: NextConfig = {
  // El deploy compila en un directorio aparte y luego lo intercambia, para no
  // arrancarle los archivos al servidor que está atendiendo: hacerlo en caliente
  // provoca 500 ("client reference manifest does not exist") durante todo el build.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  experimental: {
    // Los adjuntos del inbox viajan en base64 por server action (~33 % más
    // pesado): el límite por defecto de 1 MB los rechazaba casi todos.
    serverActions: { bodySizeLimit: "25mb" },
  },
  images: {
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 2678400,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), geolocation=()" },
          // CF-11: solo reporta; ver src/lib/security/csp.ts.
          { key: "Content-Security-Policy-Report-Only", value: buildCsp() },
        ],
      },
    ];
  },
};

export default nextConfig;
