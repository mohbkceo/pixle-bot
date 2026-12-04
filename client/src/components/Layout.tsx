import { useEffect, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Settings,
  Images,
  LogOut,
  Menu,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import type { Me } from "../lib/types";
import { cx } from "./ui";

export const NAV = [
  { to: "/generations", label: "Generations", icon: Images },
  { to: "/concepts", label: "My Concepts", icon: Sparkles },
  { to: "/usage", label: "Usage", icon: Activity },
  { to: "/settings", label: "Settings", icon: Settings },
] as const;

export function Layout({ me, children }: { me: Me; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const qc = useQueryClient();
  useEffect(() => setOpen(false), [location.pathname]);
  const logout = useMutation({
    mutationFn: () => api.post("/auth/logout"),
    onSettled: () => {
      qc.clear();
      window.location.href = "/login";
    },
  });

  const nav = (
    <nav className="flex flex-1 flex-col gap-0.5 px-3" aria-label="Main">
      {NAV.map(({ to, label, icon: Icon }, i) => (
        <div key={to}>
        {(i === 0 || to === "/settings") && <p className="px-3 pb-1 pt-4 text-xs font-medium text-ink-3">{i === 0 ? "Workspace" : "Management"}</p>}
        <NavLink
          to={to}
          className={({ isActive }) =>
            cx(
              "flex h-10 items-center gap-3 rounded-lg px-3 text-[14px] font-medium transition-colors",
              isActive
                ? "bg-sunken text-ink"
                : "text-ink-2 hover:bg-sunken/70 hover:text-ink",
            )
          }
        >
          <Icon className="size-[17px]" aria-hidden />
          {label}
        </NavLink>
        </div>
      ))}
    </nav>
  );

  const account = (
    <div className="border-t border-line p-3">
      <div className="flex items-center gap-3 rounded-lg px-2 py-1.5">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sunken text-[13px] font-semibold uppercase">
          {me.name.slice(0, 1)}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">{me.name}</p>
          <p className="truncate text-[12px] text-ink-3">{me.role}</p>
        </div>
        <button
          onClick={() => logout.mutate()}
          className="rounded-md p-2 text-ink-3 hover:bg-sunken hover:text-ink"
          aria-label="Sign out"
          title="Sign out"
        >
          <LogOut className="size-4" />
        </button>
      </div>
    </div>
  );

  const brand = (
    <div className="flex h-16 items-center gap-2.5 px-6">
      <img src="/favicon.svg" alt="" className="size-7" />
      <span className="text-[15px] font-bold tracking-tight">
        PIXEL
      </span>
    </div>
  );

  return (
    <div className="min-h-dvh lg:pl-60">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-line bg-surface lg:flex">
        {brand}
        {nav}
        {account}
      </aside>

      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-surface/95 px-4 backdrop-blur lg:hidden">
        <div className="flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="size-6" />
          <span className="font-bold">PIXEL</span>
        </div>
        <button
          onClick={() => setOpen(true)}
          className="rounded-lg p-2.5 hover:bg-sunken"
          aria-label="Open navigation"
        >
          <Menu className="size-5" />
        </button>
      </header>
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/25 lg:hidden"
          onClick={() => setOpen(false)}
        >
          <aside
            className="animate-in flex h-full w-72 max-w-[85vw] flex-col bg-surface"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pr-3">
              {brand}
              <button
                onClick={() => setOpen(false)}
                className="rounded-lg p-2.5 hover:bg-sunken"
                aria-label="Close navigation"
              >
                <X className="size-5" />
              </button>
            </div>
            {nav}
            {account}
          </aside>
        </div>
      )}

      <main className="mx-auto w-full max-w-[1280px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {children}
      </main>
    </div>
  );
}
