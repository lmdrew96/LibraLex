import type React from "react"
import type { Metadata, Viewport } from "next"
import { Geist_Mono } from "next/font/google"
import localFont from "next/font/local"
import { Toaster } from "sonner"
import { ThemeProvider } from "@/components/theme-provider"
import { PwaRegister } from "@/components/pwa-register"
import "./globals.css"

// Runs synchronously before first paint to set the .dark class from the saved
// choice (or the OS preference when unset/"system"), so there's no flash of the
// wrong theme on load. Mirrors the storage key + logic in components/theme-provider.tsx.
const themeInitScript = `
(function(){try{var t=localStorage.getItem('libralex-theme');var d=t==='dark'||((t===null||t==='system')&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark');}catch(e){}})();
`

// Self-hosted theme fonts (app/fonts). Ambery Garden is display-only — wordmark,
// headings, book titles; TimeBurner is the body face (regular + bold; 500/600
// requests resolve to the nearest file).
const amberyGarden = localFont({
  src: "./fonts/AmberyGarden.ttf",
  variable: "--font-ambery-garden",
  display: "swap",
})

const timeburner = localFont({
  src: [
    { path: "./fonts/Timeburner-Regular.ttf", weight: "400", style: "normal" },
    { path: "./fonts/Timeburner-Bold.ttf", weight: "700", style: "normal" },
  ],
  variable: "--font-timeburner",
  display: "swap",
})

const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
})

export const metadata: Metadata = {
  metadataBase: new URL("https://libra.adhdesigns.dev"),
  title: {
    default: "LibraLex",
    template: "%s · LibraLex",
  },
  description: "Your shelf, digitized — catalog what you own, want, and read.",
  applicationName: "LibraLex",
  appleWebApp: { capable: true, title: "LibraLex", statusBarStyle: "default" },
  openGraph: {
    type: "website",
    siteName: "LibraLex",
    title: "LibraLex",
    description: "Your shelf, digitized — catalog what you own, want, and read.",
  },
  twitter: {
    card: "summary_large_image",
    title: "LibraLex",
    description: "Your shelf, digitized — catalog what you own, want, and read.",
  },
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Mirrors the surface/background tokens in app/globals.css so the mobile
  // browser chrome matches the active theme.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#dbe5dc" },
    { media: "(prefers-color-scheme: dark)", color: "#16132a" },
  ],
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${amberyGarden.variable} ${timeburner.variable} ${geistMono.variable}`}
    >
      <body className="antialiased">
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <PwaRegister />
        <ThemeProvider>
          {children}
          <Toaster
            position="bottom-center"
            toastOptions={{
              style: {
                background: "var(--color-card)",
                color: "var(--color-ink)",
                border: "1px solid var(--color-lavender)",
                fontFamily: "var(--font-body)",
              },
            }}
          />
        </ThemeProvider>
      </body>
    </html>
  )
}
