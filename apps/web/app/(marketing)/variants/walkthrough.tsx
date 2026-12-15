import Image from "next/image";
import Link from "next/link";
import {
  BookOpen, Bot, CalendarDays, ClipboardList, FileClock, FileSpreadsheet, FileText,
  FolderOpen, Layers, Library, MessagesSquare, Orbit, PencilLine, Search,
  ShieldCheck, Telescope, Users, Workflow,
} from "lucide-react";

const teams = [
  { Icon: Orbit, name: "Product" },
  { Icon: PencilLine, name: "Editorial" },
  { Icon: Telescope, name: "Research" },
  { Icon: Layers, name: "Design" },
  { Icon: Workflow, name: "Operations" },
];

function TeamStrip() {
  return (
    <ul className="nv-team-strip" aria-label="Teams that can use Nautilus">
      {teams.map(({ Icon, name }) => <li key={name}><Icon aria-hidden />{name}</li>)}
    </ul>
  );
}

function Screen({ name, alt }: { name: string; alt: string }) {
  const src = `/variants/featurebase/${name}.webp`;
  return (
    <a href={src} target="_blank" rel="noopener" className="nv-frame" aria-label={`Enlarge screenshot. ${alt}`}>
      <Image alt={alt} src={src} width={2784} height={1680} unoptimized />
    </a>
  );
}

function Examples({ title, items }: { title: string; items: string[] }) {
  return (
    <fieldset className="nv-examples">
      <legend>{title}</legend>
      {items.map((text, index) => (
        <label key={text}>
          <input type="radio" name={title} defaultChecked={index === 0} aria-label={`Example ${index + 1} of ${items.length}`} />
          <span>“{text}”</span>
        </label>
      ))}
    </fieldset>
  );
}

const tools = [
  { Icon: FileText, name: "Word documents" },
  { Icon: FileSpreadsheet, name: "Excel sheets" },
  { Icon: MessagesSquare, name: "Room chat" },
  { Icon: Bot, name: "Agent Hub" },
  { Icon: BookOpen, name: "Knowledge" },
  { Icon: CalendarDays, name: "Calendar" },
];

export function Walkthrough() {
  return (
    <div className="nv-tour">
      <TeamStrip />
      <section className="nv-context">
        <h2>A message starts the discussion.<br /><span>The room keeps the context.</span></h2>
        <p>Open the draft, read the feedback, and find the person responsible for the next edit in the same place.</p>
      </section>

      <section className="nv-chapter" id="rooms">
        <h2>See where each<br /><span>project stands</span></h2>
        <div className="nv-overview">
          <Screen name="rooms" alt="Workspace overview with room statuses and starred projects." />
          <div className="nv-notes">
            <div><FolderOpen /><h3>Pick up where you left off</h3><p>Star a room to keep it in the sidebar. Filter the rest by what needs review.</p></div>
            <div><Users /><h3>Bring in the right people</h3><p>Invite teammates to your organization and add specialist agents to each room.</p></div>
          </div>
        </div>
        <div className="nv-columns">
          <div><h3>Set a shared goal</h3><p>Give the room a purpose that everyone can see when they join.</p></div>
          <div><h3>Talk beside the draft</h3><p>Keep chat open while you check a paragraph or update a spreadsheet.</p></div>
          <div><h3>Review the changes</h3><p>Use Activity to revisit an agent’s instructions, results, and saved edits.</p></div>
        </div>
      </section>

      <section className="nv-chapter" id="agents">
        <h2>Give an agent<br /><span>a job of its own</span></h2>
        <div className="nv-split">
          <Screen name="agents" alt="Atlas, a project planning assistant in Agent Hub." />
          <div>
            <details open><summary>Define a role</summary><p>Describe what your agent should do and the rules it should follow. Give it a name and a portrait your team will recognize.</p></details>
            <details><summary>Ask a private question</summary><p>Start in Agent Hub to check a fact across saved documents you can access.</p></details>
            <details><summary>Work in the room</summary><p>Mention the agent beside the document and describe the revision you need.</p></details>
            <details><summary>Schedule a follow-up</summary><p>Assign the agent a task and schedule an instruction for a specific date and time.</p></details>
          </div>
        </div>
        <Examples title="Example agent requests" items={[
          "Atlas, check the launch brief. Which tasks still need an owner before Friday?",
          "Piper, flag species names that differ between the glossary and the new chapter.",
          "Reef, compare the interview notes and cite the passages about onboarding.",
        ]} />
      </section>

      <section className="nv-chapter" id="planning">
        <h2>Turn a decision<br /><span>into a deadline</span></h2>
        <Screen name="tasks" alt="Kanban board with tasks grouped by status." />
        <div className="nv-columns">
          <div><ClipboardList /><h3>Assign the work</h3><p>Add a task to the room where the decision was made.</p></div>
          <div><Layers /><h3>Track progress</h3><p>Move work from the queue to review and then to done.</p></div>
          <div><CalendarDays /><h3>Check the calendar</h3><p>See the same tasks by due date to spot a crowded week.</p></div>
          <div><FileClock /><h3>Schedule an agent</h3><p>Set a separate run time for work an agent should start later.</p></div>
        </div>
      </section>
      <aside className="nv-interlude">
        <p>In a launch room, the brief sets the target. The board tells everyone who’s sending the invitations.</p>
        <a href="#stories">Explore team examples</a>
      </aside>

      <section className="nv-chapter" id="knowledge">
        <h2>Trace an answer<br /><span>back to the source</span></h2>
        <div className="nv-split nv-reverse">
          <Screen name="documents" alt="Document library showing project files and their review status." />
          <div>
            <details open><summary>Find a file across rooms</summary><p>Search the library by title or room name, then open the room that owns the file.</p></details>
            <details><summary>Check the evidence</summary><p>Follow a citation from Agent Hub to the document, room, and saved version the answer used.</p></details>
            <details><summary>Keep knowledge current</summary><p>Tag a source for review and inspect its findings and revision history in Knowledge.</p></details>
          </div>
        </div>
        <Examples title="Example research questions" items={[
          "Which version of the brief changed the size of the pilot?",
          "What did new users say about inviting teammates?",
          "Where did we record the final print deadline?",
        ]} />
      </section>

      <section className="nv-context nv-tools" id="tools">
        <h2>Bring the files you already use</h2>
        <p>Import a Word document or Excel spreadsheet into a draft. Save a version when you’re ready, then export a DOCX or XLSX to share outside Nautilus.</p>
        <ul>{tools.map(({Icon, name}) => <li key={name}><Icon aria-hidden />{name}</li>)}</ul>
      </section>

      <section className="nv-chapter" id="access">
        <h2>One workspace,<br /><span>many projects</span></h2>
        <div className="nv-counts" aria-label="Example workspace totals">
          {[["6","Project rooms"],["4","AI agents"],["12","Documents"],["12","Tasks"]].map(([count, label]) => (
            <div key={label}><strong>{count}</strong>{label}</div>
          ))}
        </div>
        <p>Example workspace shown in the screenshots</p>
        <div className="nv-access">
          <ShieldCheck size={42} strokeWidth={1.4} aria-hidden />
          <div><h3>Know who can see the work</h3><p>Organization members can access its rooms. A private Agent Hub chat stays with your account, and document access is checked again when you reopen a saved answer.</p></div>
          <a href="#questions">Access questions</a>
        </div>
      </section>

      <section className="nv-chapter" id="stories">
        <h2>How teams use a room</h2>
        <div className="nv-stories">
          <article><Library size={36} /><h3>Publishing a field guide</h3><p>An editor asks an agent to compare the manuscript with the glossary. The illustrator checks the flagged species and marks each plate ready for print.</p><a href="#agents">See agent workflows</a></article>
          <article><Search size={36} /><h3>Planning a product pilot</h3><p>A researcher gathers interview notes in one room. The product lead checks the source of each request before assigning the next round of fixes.</p><a href="#knowledge">See document workflows</a></article>
        </div>
      </section>

      <section className="nv-chapter nv-pricing" id="pricing">
        <h2>Pricing and early access</h2>
        <div className="nv-columns">
          <div><h3>New to Nautilus?</h3><p>Join the waitlist with your email to request early access.</p><Link href="/waitlist_page">Join the waitlist</Link></div>
          <div><h3>Planning a rollout?</h3><p>You can register your interest before choosing a plan or committing to a team size.</p></div>
          <div><h3>Already invited?</h3><p>Sign in to open your organization’s workspace and find your team’s rooms.</p><Link href="/login">Sign in</Link></div>
        </div>
      </section>
    </div>
  );
}
