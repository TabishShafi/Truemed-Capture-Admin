import type { Metadata } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { ThemeStyles } from "./theme";

// The one font pipeline. Plus Jakarta Sans is the chrome face everywhere; the
// mono face is reserved for data read off documents (and, per DESIGN.md's
// "Clinical Clarity" system, tabular numerals like requisition IDs and
// timestamps). Exposed as CSS variables consumed by globals.css (body) and
// theme.tsx (.tm-root).
const plusJakartaSans = Plus_Jakarta_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
});

const jetBrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "TrueMed Capture Admin",
  description: "Users, facilities, labs, usage and audit for TrueMed Capture",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${plusJakartaSans.variable} ${jetBrainsMono.variable}`}>
      <body>
        {/* The shared stylesheet (theme.tsx), on every page. */}
        <ThemeStyles />
        {children}
      </body>
    </html>
  );
}
