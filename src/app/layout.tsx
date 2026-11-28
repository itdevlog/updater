import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Updater Dashboard",
  description: "Self-hosted dashboard for tracking and applying updates on remote servers",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
