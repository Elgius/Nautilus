import Link from "next/link";
import { Activity, Bot, ChevronRight, FileText, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Agent } from "@/lib/agent-data";
import type { Room } from "@/lib/room-data";
import "./workspace-overview.css";

const roomStatuses = [
  { label: "Needs review", tone: "review" },
  { label: "Working", tone: "working" },
  { label: "Ready", tone: "ready" },
] as const;

export function WorkspaceOverview({
  workspaceName,
  rooms,
  agents,
  onCreateRoom,
}: {
  workspaceName: string;
  rooms: Room[];
  agents: Agent[];
  onCreateRoom: () => void;
}) {
  const counts = { "Needs review": 0, Working: 0, Ready: 0 };
  let documents = 0;
  for (const room of rooms) {
    counts[room.status]++;
    documents += room.documentCount;
  }
  const workingAgents = agents.filter((agent) => agent.status === "Working").length;

  return (
    <>
      <section className="overview-hero" aria-labelledby="overview-title">
        <div className="overview-intro">
          <h1 id="overview-title">{workspaceName}</h1>
          <p>Pick up work in a room or start something new with your agents.</p>
          <Button className="overview-create" onClick={onCreateRoom}>
            <Plus size={16} />
            Create room
          </Button>
        </div>
        <div className="overview-status-board">
          <div className="overview-status-heading">
            <h2>Room status</h2>
            <span>{rooms.length} total</span>
          </div>
          <dl className="overview-status-list">
            {roomStatuses.map(({ label, tone }) => (
              <div key={label} className="overview-status-row" data-tone={tone}>
                <dt>{label}</dt>
                <dd>
                  <span className="overview-track" aria-hidden="true">
                    <span style={{ inlineSize: rooms.length ? `${counts[label] / rooms.length * 100}%` : 0 }} />
                  </span>
                  <span className="overview-count">{counts[label]}</span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
      <nav className="overview-shortcuts" aria-label="Workspace shortcuts">
        <Link href="/workspace?view=Agents">
          <Bot size={20} aria-hidden="true" />
          <span><strong>Agent hub</strong><small>{agents.length} total, {workingAgents} working</small></span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
        <Link href="/workspace?view=Documents">
          <FileText size={20} aria-hidden="true" />
          <span><strong>Documents</strong><small>{documents} across your rooms</small></span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
        <Link href="/workspace?view=Activity">
          <Activity size={20} aria-hidden="true" />
          <span><strong>Activity</strong><small>Agent request history</small></span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </nav>
    </>
  );
}
