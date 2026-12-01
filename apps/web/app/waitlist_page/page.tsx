import type { Metadata } from "next";
import Link from "next/link";
import { WaitlistForm } from "./waitlist-form";
import "./waitlist.css";

export const metadata: Metadata = {
  title: "Join the waitlist | Nautilus",
  description: "Get early access to Nautilus, a shared workspace for your team, AI agents, and documents.",
};

export default function WaitlistPage() {
  return (
    <div className="waitlist-page">
      <div className="waitlist-artwork" aria-hidden="true" />
      <header className="waitlist-header">
        <Link href="/landing_page" className="waitlist-wordmark">nautilus</Link>
        <Link href="/login" className="waitlist-sign-in">Sign in</Link>
      </header>
      <main className="waitlist-main">
        <div className="waitlist-copy">
          <h1 className="waitlist-title">
            <span>A room for</span>{" "}
            <span>work in progress.</span>
          </h1>
          <p className="waitlist-description">
            Give every project a shared room for your team, your AI agents, and the documents you’re working on together.
          </p>
          <WaitlistForm />
        </div>
      </main>
    </div>
  );
}
