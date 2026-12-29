import type { Metadata, Viewport } from "next";
import { Fraunces, Inter } from "next/font/google";
import "./globals.css";
import { Nav } from "@/components/nav";
import { StoreProvider } from "@/state/store";
import { ThemeShell } from "@/components/theme-shell";
import { DataWarning } from "@/components/data-warning";
import { ServiceWorkerRegistration } from "@/components/service-worker-registration";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const fraunces = Fraunces({ subsets: ["latin"], variable: "--font-fraunces", display: "swap" });

export const metadata: Metadata = {
  title: "Rapport — social skills training",
  description:
    "A personal training system for practical communication skills: assess, learn, rehearse, practise for real, reflect, adapt.",
  icons: { icon: "/logo.svg", apple: "/apple-touch-icon.png" },
  manifest: "/manifest.webmanifest",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f5fb" },
    { media: "(prefers-color-scheme: dark)", color: "#0f0e1a" },
  ],
};

// The faces are self-hosted by next/font; setting their stacks as inline custom
// properties on <html> makes them win over the fallbacks in globals.css
// regardless of stylesheet order.
const fontVars = {
  "--font-inter": inter.style.fontFamily,
  "--font-fraunces": fraunces.style.fontFamily,
} as React.CSSProperties;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB" style={fontVars} suppressHydrationWarning>
      <body>
        <StoreProvider>
          <ThemeShell>
            <ServiceWorkerRegistration basePath={process.env.APP_BASE_PATH || ""} />
            <a href="#main" className="skip-link">
              Skip to content
            </a>
            <Nav />
            <div className="md:pl-56">
              <main id="main" className="mx-auto w-full max-w-3xl px-4 pt-6 pb-28 md:px-8 md:pt-10 md:pb-16">
                <DataWarning />
                {children}
              </main>
            </div>
          </ThemeShell>
        </StoreProvider>
      </body>
    </html>
  );
}
