import { ThemeController } from "@/components/theme-settings";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import "./workspace.css";
import "./agent-naming.css";
import "./workspace-theme.css";
import "./theme.css";
import "../components/knowledge/knowledge.css";
import "./auth.css";

const geist = Geist({
  variable: "--font-geist",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Agents hub — Your team, in sync",
  description:
    "A shared workspace for your people and AI agents. Bring context, conversations, and collective progress together with Agents hub.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html suppressHydrationWarning lang="en" className={`${geist.variable} ${geistMono.variable} h-full antialiased`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `(function(){var t="system";try{var v=localStorage.getItem("nautilus-theme-v1");if(v==="light"||v==="dark")t=v}catch(e){}var d=t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=t;document.documentElement.classList.toggle("dark",d);document.documentElement.style.colorScheme=d?"dark":"light"})()` }} />
      </head>
      <body className="min-h-full flex flex-col"><ThemeController />{children}</body>
    </html>
  );
}
