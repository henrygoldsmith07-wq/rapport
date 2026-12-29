"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { BarChart3, CalendarCheck, CalendarDays, MessageCircle, Network, Settings, Sparkles } from "lucide-react";

// ---------------------------------------------------------------------------
// Primary navigation: the core loop and nothing else.
//
// Four destinations, matching the four things a person actually does here:
// see what matters today, practise it, check whether it is transferring, and
// get unstuck. That is the whole product.
//
// Skills stays out of the primary loop because it is a way of looking at
// training rather than a separate job to do. It remains reachable from Today
// and from Coach, which both link to the skill a session is about, and from
// the mobile bar below, so it is never a dead end. The
// Evidence Lab is research tooling — human-labelled corpora, inter-rater
// reliability, adjudication — and it now lives under Settings → Advanced. It
// is not deleted, and every entry point still works; it is simply no longer
// pretending to be something a person needs on a Tuesday.
//
// On mobile it is a bottom bar with targets comfortably above the 44px
// minimum; on desktop it becomes a sidebar. Both render from the same list so
// they cannot drift apart, and the current page is marked with aria-current
// rather than colour alone.
// ---------------------------------------------------------------------------

const ITEMS = [
  { href: "/", label: "Today", icon: CalendarCheck },
  { href: "/practise", label: "Practise", icon: Sparkles },
  { href: "/progress", label: "Progress", icon: BarChart3 },
  { href: "/coach", label: "Coach", icon: MessageCircle },
];

// Not a fifth destination in the loop: on a wide screen Skills is a secondary
// link in the sidebar, where it belongs, and Preparation sits beside it — it is a
// way into the same loop (an upcoming event is just a deadline for the mission),
// not a separate job.
//
// The bottom bar has no room for a second tier, so it keeps Skills. Preparation
// is contextual on a phone: it appears on Today when there is something coming
// up, which is the only time it is worth a tap.
const SECONDARY_ITEMS = [
  { href: "/prepare", label: "Prepare", icon: CalendarDays },
  { href: "/skills", label: "All skills", icon: Network },
];
const MOBILE_EXTRA_ITEMS = [{ href: "/skills", label: "Skills", icon: Network }];

export function Nav() {
  const pathname = usePathname();
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <>
      {/* Desktop sidebar */}
      <nav
        aria-label="Primary"
        className="fixed inset-y-0 left-0 z-20 hidden w-56 flex-col border-r px-3 py-6 md:flex"
        style={{ background: "var(--sidebar)", borderColor: "var(--border)" }}
      >
        <Link href="/" className="mb-6 flex items-center gap-2.5 px-3 font-display text-xl font-semibold tracking-tight">
          <Image src="/logo.svg" alt="" width={24} height={24} className="rounded-md" aria-hidden="true" />
          Rapport
        </Link>
        <ul className="flex flex-1 flex-col gap-1">
          {ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-sm font-medium transition-colors"
                  style={{
                    background: active ? "var(--accent-soft)" : "transparent",
                    color: active ? "var(--accent)" : "var(--text-muted)",
                  }}
                >
                  <Icon size={18} aria-hidden="true" />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
        {/* Secondary: views onto training rather than parts of the loop. */}
        <nav aria-label="Secondary" className="mb-3 border-t pt-3" style={{ borderColor: "var(--border)" }}>
          {SECONDARY_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-sm transition-colors"
                style={{
                  background: active ? "var(--accent-soft)" : "transparent",
                  color: active ? "var(--accent)" : "var(--text-faint)",
                }}
              >
                <Icon size={18} aria-hidden="true" />
                {item.label}
              </Link>
            );
          })}
        </nav>
        <Link
          href="/settings"
          aria-current={pathname.startsWith("/settings") ? "page" : undefined}
          className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-sm transition-colors"
          style={{
            background: pathname.startsWith("/settings") ? "var(--accent-soft)" : "transparent",
            color: pathname.startsWith("/settings") ? "var(--accent)" : "var(--text-faint)",
          }}
        >
          <Settings size={18} aria-hidden="true" />
          Settings &amp; privacy
        </Link>
      </nav>

      {/* Mobile bottom bar */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-20 border-t md:hidden"
        style={{ background: "var(--sidebar)", borderColor: "var(--border)", paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <ul className="flex">
          {[...ITEMS, ...MOBILE_EXTRA_ITEMS].map((item) => {
            const Icon = item.icon;
            const active = isActive(item.href);
            return (
              <li key={item.href} className="flex-1">
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className="flex min-h-[56px] flex-col items-center justify-center gap-1 py-2 text-[11px] font-medium"
                  style={{ color: active ? "var(--accent)" : "var(--text-faint)" }}
                >
                  <Icon size={20} aria-hidden="true" />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}

