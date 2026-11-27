"use client";
import Link from "next/link";
import { useId, type ReactNode } from "react";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

export function NavMain({
  items,
}: {
  items: {
    title: string;
    icon: ReactNode;
    isActive: boolean;
    onClick: () => void;
    href: string;
    onPrefetch?: () => void;
    unreadCount?: number;
  }[];
}) {
  const navId = useId();
  return (
    <nav className="workspace-sidebar-nav" aria-label="Workspace navigation">
      <SidebarGroup>
        <SidebarGroupLabel>Workspace</SidebarGroupLabel>
        <SidebarMenu>
          {items.map((item, index) => (
            <SidebarMenuItem key={item.title}>
              <SidebarMenuButton
                render={<Link href={item.href} prefetch onMouseEnter={item.onPrefetch} onFocus={item.onPrefetch} />}
                tooltip={item.title}
                isActive={item.isActive}
                aria-current={item.isActive ? "page" : undefined}
                aria-describedby={item.unreadCount ? `${navId}-${index}` : undefined}
                onClick={item.onClick}
              >
                {item.icon}
                <span>{item.title}</span>
              </SidebarMenuButton>
              {!!item.unreadCount && (
                <SidebarMenuBadge id={`${navId}-${index}`}>
                  {item.unreadCount}<span className="sr-only"> unread {item.unreadCount === 1 ? "message" : "messages"}</span>
                </SidebarMenuBadge>
              )}
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroup>
    </nav>
  );
}
