import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Harness Viewer",
  description: "Inspect Claude and Codex payloads turn by turn.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[radial-gradient(circle_at_top_left,rgba(29,126,167,0.14),transparent_28%),radial-gradient(circle_at_top_right,rgba(232,119,34,0.16),transparent_22%),linear-gradient(180deg,#f7f0e6_0%,#efe6d7_100%)] text-[#1d2933] [font-family:'IBM_Plex_Sans','Avenir_Next','Segoe_UI',sans-serif]">
        {children}
      </body>
    </html>
  );
}
