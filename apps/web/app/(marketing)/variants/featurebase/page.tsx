import { Actions, Closing, Header } from "../shared";
import { RoomPreview } from "./room-preview";
import { Walkthrough } from "../walkthrough";
import "../variants.css";

export const metadata = { title: "Nautilus | Project rooms for people and AI", robots: { index: false } };

export default function BlueLanding() {
  return (
    <div className="nv-page nv-blue">
      <div className="nv-sky">
        <Header />
        <main>
          <div className="nv-intro">
            <h1>One room for your team<br /><span>and your AI agents</span></h1>
            <p>Discuss a draft, ask an agent for a second look, and assign the next step without leaving your project room.</p>
            <Actions />
          </div>
          <RoomPreview />
        </main>
      </div>
      <Walkthrough />
      <section id="guide" className="nv-guide">
        <h2>From the first draft<br /><span>to launch day</span></h2>
        <ol>
          <li><h3>Give the project a room</h3><p>Set a goal and save the brief alongside your team’s conversation.</p></li>
          <li><h3>Bring in a specialist</h3><p>Give an agent your review criteria. Ask it to flag missing details in the draft while your team edits.</p></li>
          <li><h3>Decide who does what</h3><p>Assign follow-up tasks and due dates. Check the board to see what’s ready to ship.</p></li>
        </ol>
      </section>
      <Closing />
    </div>
  );
}
