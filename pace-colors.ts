import { z } from "zod";

export const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i, "Use a six-digit hex color such as #DEB43B.");
export const defaults = { healthy: "#70B789", warning: "#DEB43B", critical: "#EF6262" };

export function paceColors(settings: {
  paceGreen?: unknown;
  paceYellow?: unknown;
  paceRed?: unknown;
}) {
  return {
    healthy: hexColor.safeParse(settings.paceGreen).data ?? defaults.healthy,
    warning: hexColor.safeParse(settings.paceYellow).data ?? defaults.warning,
    critical: hexColor.safeParse(settings.paceRed).data ?? defaults.critical,
  };
}
