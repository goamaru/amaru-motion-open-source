"use client";

import { useSession, signOut } from "next-auth/react";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Sun, Moon, LogOut, Settings } from "lucide-react";
import Link from "next/link";

export function DashboardHeader() {
  const { data: session } = useSession();
  const { theme, toggle } = useTheme();
  const user = session?.user;

  return (
    <header className="ember-glass sticky top-0 z-40 border-b border-[rgba(255,255,255,0.08)]">
      <div className="mx-auto flex h-12 max-w-[1320px] items-center justify-between px-4 md:px-7">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="flex items-center gap-2 whitespace-nowrap transition-opacity hover:opacity-100"
          >
            <span className="text-[11px] font-extralight tracking-[0.4em] text-[rgba(255,255,255,0.50)]">
              AMARU
            </span>
            <span className="text-[11px] font-extralight tracking-[0.4em] text-[rgba(255,255,255,0.35)]">
              MOTION
            </span>
          </Link>
          <span className="rounded-full border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-2.5 py-1 text-[10px] font-light tracking-[0.2em] text-[rgba(255,255,255,0.45)]">
            PROJECTS
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggle}
            className="h-8 w-8 rounded-full border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] text-[rgba(255,255,255,0.68)] hover:bg-[rgba(255,255,255,0.06)] hover:text-[rgba(255,255,255,0.86)]"
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
            <span className="sr-only">Toggle theme</span>
          </Button>

          {user && (
            <DropdownMenu>
              <DropdownMenuTrigger className="relative flex h-8 w-8 items-center justify-center rounded-full border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] outline-none transition-colors hover:bg-[rgba(255,255,255,0.06)] focus-visible:ring-2 focus-visible:ring-ring">
                <Avatar className="h-7 w-7">
                  <AvatarImage
                    src={user.image ?? undefined}
                    alt={user.name ?? "User"}
                  />
                  <AvatarFallback className="bg-primary text-xs text-primary-foreground">
                    {user.name
                      ?.split(" ")
                      .map((n) => n[0])
                      .join("")
                      .toUpperCase() ?? "U"}
                  </AvatarFallback>
                </Avatar>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-48 rounded-xl border-[rgba(255,255,255,0.08)] bg-[rgba(12,12,18,0.92)] text-[rgba(255,255,255,0.84)] backdrop-blur-xl"
              >
                <div className="px-2 py-1.5">
                  <p className="text-sm font-medium">{user.name}</p>
                  <p className="text-xs text-[rgba(255,255,255,0.45)]">{user.email}</p>
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="rounded-lg"
                  onClick={() => window.location.href = "/settings"}
                >
                  <Settings className="mr-2 h-4 w-4" />
                  Settings
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="rounded-lg text-destructive focus:text-destructive"
                  onClick={() => signOut({ callbackUrl: "/login" })}
                >
                  <LogOut className="mr-2 h-4 w-4" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </header>
  );
}
