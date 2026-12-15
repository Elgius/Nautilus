import Image from "next/image";
import { Imbue } from "next/font/google";
import { Actions, Closing, Header } from "../shared";
import { RoomPreview } from "../featurebase/room-preview";
import { Walkthrough } from "../walkthrough";
import "../variants.css";

const imbue = Imbue({ subsets: ["latin"], variable: "--preview-display", weight: ["500", "600"] });

export const metadata = { title: "Nautilus | A shared room for every project", robots: { index: false } };

export default function ArchiveLanding() {
  return (
    <div className={`nv-page nv-archive ${imbue.variable}`}>
      <Header />
      <main>
        <section className="nv-spread">
          <div>
            <h1>A room for<br />every project</h1>
            <p>Give your team and AI agents a shared place to discuss ideas, edit documents, and decide what comes next.</p>
            <Actions />
          </div>
          <div className="nv-deck">
            <Image src="/variants/moth.svg" width={398} height={698} loading="eager" alt="Silver moth on a charcoal card with mirrored filigree" />
            <Image src="/variants/heron.svg" width={404} height={698} loading="eager" alt="A heron crossing an amber sun above a silver tide" />
          </div>
        </section>
        <RoomPreview />
        <Walkthrough />
        <section className="nv-story">
          <Image src="/variants/moon.svg" width={214} height={560} alt="" />
          <div>
            <h2>Inside a project room</h2>
            <p>Imagine your team is publishing a field guide. The editor, illustrator, and an AI reviewer all work from the same manuscript.</p>
            <div id="guide">
              <details open>
                <summary>Collect the drafts</summary>
                <p>Save the manuscript in the room and set a goal for the next edition. Your team can open the latest version beside the conversation.</p>
              </details>
              <details>
                <summary>Ask an agent to review the text</summary>
                <p>Give your reviewer a rule to flag inconsistent species names. Mention the agent in the room and ask it to check the new chapter.</p>
              </details>
              <details>
                <summary>Plan the next edition</summary>
                <p>Assign corrections to the editor and new plates to the illustrator. Use Calendar to check the deadlines before the guide goes to print.</p>
              </details>
            </div>
          </div>
        </section>
      </main>
      <Image className="nv-ornament" src="/variants/tracery.svg" width={250} height={108} alt="" />
      <Closing />
    </div>
  );
}
