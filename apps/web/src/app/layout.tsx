import type { Metadata, Viewport } from "next";
import { DM_Sans, Fraunces, Literata } from "next/font/google";
import "../styles/globals.css";

// Self-hosted by next/font at build time; exposed as variables that globals.css maps to tokens.
const fraunces = Fraunces({ subsets: ["latin"], weight: ["600"], variable: "--font-fraunces-loaded", display: "swap" });
const literata = Literata({ subsets: ["latin"], variable: "--font-literata-loaded", display: "swap" });
const dmSans = DM_Sans({ subsets: ["latin"], variable: "--font-dm-sans-loaded", display: "swap" });

export const metadata: Metadata = {
  title: "Inkwise · Own your ink. Skip the slop.",
  description:
    "An AI writing editor that teaches clear, correct English while keeping your voice unmistakably yours.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${fraunces.variable} ${literata.variable} ${dmSans.variable}`}>
      <body className="bg-paper text-body font-ui">{children}</body>
    </html>
  );
}
