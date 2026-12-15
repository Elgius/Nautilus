import { ApiUnavailable } from "@/components/auth/api-unavailable";
import { readServerApi } from "@/lib/server-api";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { RoomWorkspace } from "@/components/room/room-workspace";
import { headers } from "next/headers";
import { requireSession } from "@/lib/auth-server";
import type { RoomDetail } from "@/lib/room-client";
import { WorkspaceGate } from "@/components/auth/workspace-gate";
import "./room.css";

export const metadata = { title: "Room — Agents hub" };

async function SavedRoom({ roomId, documentId, returnTo }: { roomId: string; documentId?: string; returnTo: string }) {
  const sessionResult = await requireSession(returnTo);
  if (sessionResult.status === "unavailable") return <ApiUnavailable />;
  const session = sessionResult.data;
  if (!session.activeOrganization) return null;
  const result = await readServerApi<RoomDetail>(
    `/api/organizations/${encodeURIComponent(session.activeOrganization.id)}/rooms/${encodeURIComponent(roomId)}`,
    (await headers()).get("cookie") || "",
  );
  if (result.status === "unavailable") return <ApiUnavailable />;
  if (result.status === "http-error") {
    if (result.code === 404) notFound();
    if (result.code === 401) redirect(`/login?${new URLSearchParams({ next: returnTo })}`);
    throw new Error("Couldn’t load this room. Please try again.");
  }
  const data = result.data;
  return <RoomWorkspace key={`${roomId}:${documentId ?? ""}`} initialData={data} initialDocumentId={documentId} />;
}

async function RoomRoute({ params, searchParams }: { params: Promise<{ room: string }>; searchParams: Promise<{ document?: string }> }) {
  const { room: encodedRoom } = await params;
  let room: string;
  try {
    room = decodeURIComponent(encodedRoom);
  } catch {
    notFound();
  }
  if (!room.startsWith("room-id=") || room.length <= "room-id=".length) {
    notFound();
  }
  const { document } = await searchParams;
  const documentId = typeof document === "string" ? document : undefined;
  const roomId = room.slice("room-id=".length);
  const roomPath = `/room-id=${encodeURIComponent(roomId)}`;
  const returnTo = documentId === undefined
    ? roomPath
    : `${roomPath}?${new URLSearchParams({ document: documentId })}`;
  return (
    <WorkspaceGate returnTo={returnTo}>
      <SavedRoom roomId={roomId} documentId={documentId} returnTo={returnTo} />
    </WorkspaceGate>
  );
}

export default function Page({
  params, searchParams,
}: {
  params: Promise<{ room: string }>;
  searchParams: Promise<{ document?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="room-loading" role="status">
          Opening room…
        </div>
      }
    >
      <RoomRoute params={params} searchParams={searchParams} />
    </Suspense>
  );
}
