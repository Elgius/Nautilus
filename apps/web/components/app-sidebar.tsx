"use client";

import { useRouter } from "next/navigation";

import {
  Building2,
  ChevronsUpDown,
  CircleHelp,
  Hash,
  Settings2,
  Users,
} from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { NavMain } from "@/components/nav-main";
import { NavProjects } from "@/components/nav-projects";
import { NavUser } from "@/components/nav-user";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import "./app-sidebar.css";
import type { LucideIcon } from "lucide-react";

export type WorkspaceView =
  | "Overview"
  | "Kanban"
  | "Calendar"
  | "Rooms"
  | "Agents"
  | "Documents"
  | "Knowledge"
  | "Activity"
  | "Settings";

type AppSidebarProps = {
  workspaceName: string;
  view: WorkspaceView;
  navigation: { label: WorkspaceView; icon: LucideIcon }[];
  rooms: { id: string; name: string; favorite: boolean }[];
  roomsLoading?: boolean;
  roomsError?: string;
  onRetryRooms?: () => void;
  unreadAgentMessages?: number;
  onPrefetch?: (view: WorkspaceView) => void;
  onNavigateLink?: () => void;
  onNavigate: (view: WorkspaceView) => void;
  onOpenRoom: (id: string) => void;
  onAction: (action: "room" | "invite" | "help" | "notifications") => void;
};

export function AppSidebar({
  workspaceName,
  view,
  navigation,
  rooms,
  unreadAgentMessages,
  roomsLoading,
  roomsError,
  onRetryRooms,
  onNavigate,
  onPrefetch,
  onNavigateLink,
  onOpenRoom,
  onAction,
}: AppSidebarProps) {
  const { isMobile, setOpenMobile } = useSidebar();
  const router = useRouter();
  function run(action: () => void) {
    setOpenMobile(false);
    action();
  }
  return (
    <Sidebar collapsible="icon" variant="sidebar" className="workspace-sidebar">
      <SidebarHeader className="workspace-sidebar-header">
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<SidebarMenuButton className="workspace-sidebar-switcher" size="lg" tooltip={workspaceName} aria-label={`${workspaceName} workspace menu`} />}
              >
                <BrandMark className="workspace-sidebar-mark" />
                <span className="workspace-sidebar-name">{workspaceName}</span>
                <ChevronsUpDown className="workspace-sidebar-disclosure" aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side={isMobile ? "bottom" : "right"}
                align="start"
              >
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Workspace</DropdownMenuLabel>
                  <DropdownMenuItem
                    onClick={() => run(() => router.push("/organizations"))}
                  >
                    <Building2 />
                    Switch organisation
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => run(() => onNavigate("Settings"))}
                  >
                    <Settings2 />
                    Workspace settings
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain
          items={navigation.map(({ label, icon: Icon }) => ({
            title: label === "Agents" ? "Agent hub" : label,
            icon: <Icon />,
            isActive: view === label,
            href: label === "Kanban" ? "/kanban" : label === "Calendar" ? "/calendar" : `/workspace?view=${label}`,
            onClick: () => run(() => onNavigateLink?.()),
            onPrefetch: () => onPrefetch?.(label),
            unreadCount: label === "Agents" ? unreadAgentMessages : undefined,
          }))}
        />
        <NavProjects
          loading={roomsLoading}
          error={roomsError}
          onRetry={onRetryRooms}
          projects={rooms
            .filter((room) => room.favorite)
            .map((room) => ({
              id: room.id,
              name: room.name,
              icon: <Hash />,
              onClick: () => run(() => onOpenRoom(room.id)),
            }))}
          onCreate={() => run(() => onAction("room"))}
        />
      </SidebarContent>
      <SidebarFooter className="workspace-sidebar-footer">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Invite teammates"
              onClick={() => run(() => onAction("invite"))}
            >
              <Users />
              <span>Invite teammates</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Help & getting started"
              onClick={() => run(() => onAction("help"))}
            >
              <CircleHelp />
              <span>Help & getting started</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <NavUser
          onSettings={() => run(() => onNavigate("Settings"))}
          onNotifications={() => run(() => onAction("notifications"))}
        />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
