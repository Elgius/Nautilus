"use client";

import { useEffect, useRef } from "react";
import Image from "next/image";
import {
  Bot,
  Sparkles,
  Compass,
  Code2,
  BookOpen,
  ChartNoAxesCombined,
} from "lucide-react";
import { avatarShapes, type Agent, type AvatarIcon, type AvatarShape } from "@/lib/agent-data";
import type { AvatarDesign } from "@/lib/avatar-generation";
import { BotAvatar } from './bot-avatar';
import type { AvatarState } from 'open-bot-avatar';
import type { BotAvatarDesign, LegacyAvatarDesign } from '../../../../shared/avatar-design';
import { parseAvatarDesign } from '../../../../shared/avatar-design';
import type { AgentAppearance } from '../../../../shared/agent-appearance';

export const avatarIcons = {
  bot: Bot,
  sparkles: Sparkles,
  compass: Compass,
  code: Code2,
  book: BookOpen,
  chart: ChartNoAxesCombined,
} satisfies Partial<Record<AvatarIcon, typeof Bot>>;

function presetDesign(shape: AvatarShape, path: string): BotAvatarDesign {
  return {
    definition: { version: 1, id: shape, name: shape, body: { path }, eyes: { x: 51, y: 55, spacing: 22, scale: 1.3 } },
    color: "inherit",
  };
}

// Keep the existing outlines inside Open Bot Avatar's 8–92 geometry safe area.
const presets: Record<AvatarShape, BotAvatarDesign> = {
  circle: presetDesign("circle", "M50 11.82A38.18 38.18 0 1 0 50 88.18A38.18 38.18 0 1 0 50 11.82Z"),
  oval: presetDesign("oval", "M50 18.46C25.1 18.46 10.99 34.23 10.99 52.49C10.99 70.75 28.42 81.54 50 81.54C71.58 81.54 89.01 70.75 89.01 52.49C89.01 34.23 74.9 18.46 50 18.46Z"),
  square: presetDesign("square", "M26.76 15.97L73.24 15.97Q84.03 15.97 84.03 26.76L84.03 73.24Q84.03 84.03 73.24 84.03L26.76 84.03Q15.97 84.03 15.97 73.24L15.97 26.76Q15.97 15.97 26.76 15.97Z"),
  pill: presetDesign("pill", "M35.89 25.1L64.11 25.1A24.9 24.9 0 0 1 64.11 74.9L35.89 74.9A24.9 24.9 0 0 1 35.89 25.1Z"),
  triangle: presetDesign("triangle", "M43.36 16.8Q50 6.01 56.64 16.8L87.35 71.58Q93.99 84.03 79.88 84.03L20.12 84.03Q6.01 84.03 12.65 71.58Z"),
  hexagon: presetDesign("hexagon", "M44.19 12.65Q50 9.33 55.81 12.65L80.71 27.59Q86.52 30.91 86.52 37.55L86.52 63.28Q86.52 69.92 80.71 73.24L55.81 88.18Q50 91.5 44.19 88.18L19.29 73.24Q13.48 69.92 13.48 63.28L13.48 37.55Q13.48 30.91 19.29 27.59Z"),
  cloud: presetDesign("cloud", "M26.76 76.56C8.5 76.56 6.84 55.81 19.29 47.51C14.31 30.91 30.08 17.63 44.19 25.1C56.64 14.31 74.9 23.44 74.9 37.55C94.82 40.87 95.65 65.77 80.71 70.75C74.9 84.03 59.96 85.69 50 79.05C41.7 85.69 31.74 83.2 26.76 76.56Z"),
  drop: presetDesign("drop", "M50 9.33C41.7 20.12 16.8 45.85 16.8 59.96A33.2 29.88 0 0 0 83.2 59.96C83.2 45.85 58.3 20.12 50 9.33Z"),
};

export function isAvatarShape(icon: AvatarIcon): icon is AvatarShape {
  return (avatarShapes as readonly string[]).includes(icon);
}

export function AgentShape({ shape, design, animated = false, mood = "idle", state }: { shape: AvatarShape; design?: AvatarDesign; animated?: boolean; mood?: "idle" | "thinking" | "happy"; state?: AvatarState }) {
  if (design && 'bodyPath' in design) return <LegacyAgentShape design={design} animated={animated} />;
  return <BotAvatar design={design ?? presets[shape]} animated={animated} mood={mood} state={state} />;
}

function LegacyAgentShape({ design, animated }: { design: LegacyAvatarDesign; animated: boolean }) {
  const motion = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!animated || !motion.current) return;
    const element = motion.current;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let blinkTimer: number | undefined;
    let openEyesTimer: number | undefined;
    let glanceTimer: number | undefined;
    let pointerFrame: number | undefined;
    let lastPointerAt = 0;

    function look(x: number, y: number) {
      element.style.setProperty("--eye-x", `${x}px`);
      element.style.setProperty("--eye-y", `${y}px`);
    }
    function scheduleBlink() {
      blinkTimer = window.setTimeout(() => {
        element.dataset.blinking = "true";
        openEyesTimer = window.setTimeout(() => {
          delete element.dataset.blinking;
          scheduleBlink();
        }, 180);
      }, 2500 + Math.random() * 4500);
    }
    function scheduleGlance() {
      glanceTimer = window.setTimeout(() => {
        if (Date.now() - lastPointerAt > 2500) look(Math.random() * 6 - 3, Math.random() * 4 - 2);
        scheduleGlance();
      }, 2200 + Math.random() * 2800);
    }
    function stop() {
      window.clearTimeout(blinkTimer);
      window.clearTimeout(openEyesTimer);
      window.clearTimeout(glanceTimer);
      if (pointerFrame !== undefined) window.cancelAnimationFrame(pointerFrame);
      pointerFrame = undefined;
      delete element.dataset.blinking;
      element.dataset.motion = "paused";
      look(0, 0);
    }
    function syncMotion() {
      stop();
      if (reducedMotion.matches || document.hidden) return;
      element.dataset.motion = "active";
      scheduleBlink();
      scheduleGlance();
    }
    function followPointer(event: PointerEvent) {
      if (reducedMotion.matches || document.hidden || event.pointerType !== "mouse") return;
      lastPointerAt = Date.now();
      if (pointerFrame !== undefined) window.cancelAnimationFrame(pointerFrame);
      pointerFrame = window.requestAnimationFrame(() => {
        const bounds = element.getBoundingClientRect();
        const x = (event.clientX - bounds.left - bounds.width / 2) / (window.innerWidth / 2);
        const y = (event.clientY - bounds.top - bounds.height / 2) / (window.innerHeight / 2);
        look(Math.max(-4, Math.min(4, x * 4)), Math.max(-3, Math.min(3, y * 3)));
        pointerFrame = undefined;
      });
    }

    element.style.setProperty("--avatar-idle-duration", `${3.8 + Math.random() * 1.6}s`);
    syncMotion();
    reducedMotion.addEventListener("change", syncMotion);
    document.addEventListener("visibilitychange", syncMotion);
    document.addEventListener("pointermove", followPointer, { passive: true });
    return () => {
      stop();
      reducedMotion.removeEventListener("change", syncMotion);
      document.removeEventListener("visibilitychange", syncMotion);
      document.removeEventListener("pointermove", followPointer);
    };
  }, [animated]);

  const avatar = (
    <svg viewBox="0 0 100 100" fill="none" aria-hidden="true" className="agent-shape" style={{ color: design.color }}>
      <g className="agent-shape-body">
        <path d={design.bodyPath} fill="currentColor" />
        <g className="agent-shape-gaze">
          <g fill="#050505" className="agent-shape-eyes" style={{
            transformOrigin: `${(design.eyes[0].cx + design.eyes[1].cx) / 2}px ${(design.eyes[0].cy + design.eyes[1].cy) / 2}px`,
          }}>
            {design.eyes.map((eye, index) => (
              <ellipse key={index} cx={eye.cx} cy={eye.cy} rx={eye.rx} ry={eye.ry} />
            ))}
          </g>
        </g>
      </g>
    </svg>
  );
  return animated ? <span ref={motion} className="agent-shape-motion" aria-hidden="true">{avatar}</span> : avatar;
}

export function AgentPortrait({
  agent,
  small = false,
  animated = false,
  state,
  activityLabel,
}: {
  agent?: Pick<Agent, "name"> & AgentAppearance;
  small?: boolean;
  animated?: boolean;
  state?: AvatarState;
  activityLabel?: string;
}) {
  const icon = agent?.avatarIcon ?? "bot";
  const shape = isAvatarShape(icon) ? icon : null;
  let design: AvatarDesign | undefined;
  if (agent?.avatarDesign != null) {
    try { design = parseAvatarDesign(agent.avatarDesign); } catch { /* Fall back to the preset. */ }
  }
  const Icon = avatarIcons[icon as keyof typeof avatarIcons] ?? Bot;
  return (
    <span
      title={activityLabel && agent ? `${agent.name} · ${activityLabel}` : agent?.name}
      role={activityLabel ? "img" : undefined}
      aria-label={activityLabel && agent ? `${agent.name}: ${activityLabel}` : undefined}
      data-avatar-state={state}
      className={`agent-avatar agent-portrait ${agent?.color ?? "green"} ${(shape || design) && !agent?.avatarUrl ? "agent-shape-portrait" : ""} ${small ? "avatar-small" : ""}`}
    >
      {agent?.avatarUrl ? (
        <Image
          src={agent.avatarUrl}
          alt=""
          fill
          sizes="80px"
          unoptimized
          className="object-cover"
        />
      ) : design || shape ? (
        <AgentShape key={`${shape}-${agent?.color}`} shape={shape ?? "circle"} design={design} animated={animated && !small} state={state} />
      ) : (
        <Icon size={small ? 13 : 18} />
      )}
    </span>
  );
}
