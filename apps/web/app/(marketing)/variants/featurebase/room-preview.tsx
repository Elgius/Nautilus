"use client";

import Image from "next/image";
import { useState } from "react";
import { Bot, Columns3, FileText, MessagesSquare } from "lucide-react";

const views = [
  {
    label: "Room",
    Icon: MessagesSquare,
    src: "/variants/featurebase/chat.webp",
    alt: "Product launch room with team chat beside the editable launch brief.",
  },
  {
    label: "Agent Hub",
    Icon: Bot,
    src: "/variants/featurebase/agents.webp",
    alt: "Agent Hub with Atlas, a project planning agent, selected for a private chat.",
  },
  {
    label: "Documents",
    Icon: FileText,
    src: "/variants/featurebase/documents.webp",
    alt: "Searchable workspace library of documents and spreadsheets with their room names.",
  },
  {
    label: "Kanban",
    Icon: Columns3,
    src: "/variants/featurebase/tasks.webp",
    alt: "Kanban board with project tasks, owners and deadlines across four stages.",
  },
];

export function RoomPreview() {
  const [view, setView] = useState(views[0]);

  return (
    <section id="project" aria-label="Nautilus screenshots" className="nv-preview">
      <div className="nv-tabs" role="group" aria-label="Choose a product view">
        {views.map((item) => (
          <button key={item.src} aria-pressed={view === item} onClick={() => setView(item)}>
            <item.Icon size={16} aria-hidden />{item.label}
          </button>
        ))}
      </div>
      <a
        className="nv-screenshot"
        href={view.src}
        target="_blank"
        rel="noopener"
        aria-label={`Open full-size ${view.label} screenshot in a new tab`}
      >
        <Image
          src={view.src}
          alt={view.alt}
          width={2784}
          height={1680}
          loading="eager"
          unoptimized
        />
      </a>
    </section>
  );
}
