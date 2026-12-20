import { Avatar, AvatarFallback, AvatarImage, cn } from "@openmemory/ui";
import { UserRound } from "lucide-react";
import { safeAvatarUrl } from "./lib/urls";

export function getInitials(name?: string, email?: string): string {
  const source = (name || "").trim();
  if (source) {
    const parts = source.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0] ?? ""}${parts.at(-1)?.[0] ?? ""}`.toUpperCase();
    }
    return source.slice(0, 2).toUpperCase();
  }
  const local = (email || "").split("@")[0]?.trim() ?? "";
  if (local) {
    return local.slice(0, 2).toUpperCase();
  }
  return "";
}

export type AuthUser = {
  id: string;
  email: string;
  name?: string;
  image?: string | null;
};

const AVATAR_SIZES = {
  lg: "size-10 text-sm",
  md: "size-8 text-xs",
  sm: "size-7 text-[11px]",
} as const;

/** shadcn Avatar with a safe (https-only) image and initials fallback. */
export function UserAvatar({
  className,
  email,
  image,
  name,
  size = "sm",
}: Readonly<{
  className?: string;
  email?: string;
  image?: string | null;
  name?: string;
  size?: keyof typeof AVATAR_SIZES;
}>) {
  const safeSrc = safeAvatarUrl(image);
  const initials = getInitials(name, email);
  return (
    <Avatar className={cn(AVATAR_SIZES[size], "rounded-lg", className)}>
      {safeSrc ? (
        <AvatarImage
          alt={name || email || "User avatar"}
          referrerPolicy="no-referrer"
          src={safeSrc}
        />
      ) : null}
      <AvatarFallback className="rounded-lg border border-border">
        {initials || (
          <UserRound
            aria-hidden="true"
            className="size-3.5 text-muted-foreground"
          />
        )}
      </AvatarFallback>
    </Avatar>
  );
}
