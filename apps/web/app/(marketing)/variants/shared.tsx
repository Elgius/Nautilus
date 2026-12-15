import Link from "next/link";
import { Shell } from "lucide-react";


export function Header() {
  return (
    <header className="nv-header">
      <Link className="nv-brand" href="/"><Shell aria-hidden size={30} strokeWidth={1.6} />nautilus</Link>
      <nav aria-label="Main">
        <a href="#rooms">Rooms</a>
        <a href="#agents">Agents</a>
        <a href="#pricing">Pricing</a>
        <a href="#guide">How it works</a>
        <a href="#questions">FAQ</a>
      </nav>
      <div className="nv-actions">
        <Link href="/login">Sign in</Link>
        <Link className="nv-primary" href="/waitlist_page">Join the waitlist</Link>
      </div>
    </header>
  );
}

export function Actions() {
  return (
    <div className="nv-actions">
      <Link className="nv-primary" href="/waitlist_page">Join the waitlist</Link>
      <a className="nv-secondary" href="#project">Explore a room</a>
    </div>
  );
}

const questions = [
  ["Who can see my project room?", "Members of your organization can open its rooms. For a private conversation with an agent, start a chat in Agent Hub."],
  ["Can I create my own AI teammate?", "Yes. Describe the job in Agent Hub, choose a portrait and set the rules your agent should follow. Then add it to your project room."],
  ["How can I check an agent’s answer?", "Ask about a saved document in Agent Hub. When an answer draws on that document, its citation identifies the room, file and saved version."],
  ["Where can I find my team’s tasks?", "Open Kanban to see tasks by status, or switch to Calendar to see the same work by due date."],
];

export function Closing() {
  return (
    <>
      <section className="nv-questions" id="questions">
        <h2>Common questions</h2>
        <div>{questions.map(([question, answer]) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}</div>
      </section>
      <section className="nv-final">
        <Shell size={52} strokeWidth={1.25} aria-hidden />
        <h2>What will your team work on first?</h2>
        <p>Bring your next draft, the people editing it, and an AI reviewer into one room.</p>
        <div className="nv-actions">
          <Link className="nv-primary" href="/waitlist_page">Join the waitlist</Link>
          <Link className="nv-secondary" href="/login">Sign in</Link>
        </div>
      </section>
      <footer className="nv-footer">
        <Link className="nv-brand" href="/"><Shell aria-hidden size={28} />nautilus</Link>
        <nav aria-label="Product"><strong>Product</strong><a href="#rooms">Rooms</a><a href="#agents">Agent Hub</a><a href="#planning">Planning</a><a href="#knowledge">Knowledge</a></nav>
        <nav aria-label="Resources"><strong>Explore</strong><a href="#project">Product tour</a><a href="#stories">Team examples</a><a href="#tools">File formats</a><a href="#questions">FAQ</a></nav>
        <nav aria-label="Account"><strong>Access</strong><a href="#access">Permissions</a><a href="#pricing">Pricing</a><Link href="/login">Sign in</Link><Link href="/waitlist_page">Join the waitlist</Link></nav>
      </footer>
    </>
  );
}
