/**
 * Shared Fluent 2 / WinUI 3 dark & light tokens for the React Native mobile UI.
 */
export const FluentDarkTheme = {
  bg: "#202020",
  layer: "#272727",
  card: "#2D2D2D",
  border: "rgba(255, 255, 255, 0.08)",
  textPrimary: "#FFFFFF",
  textSecondary: "rgba(255, 255, 255, 0.78)",
  textTertiary: "rgba(255, 255, 255, 0.54)",
  accent: "#60CDFF",
  textOnAccent: "#000000",
  ok: "#6CCB5F",
  danger: "#FF99A4",
} as const;

export const FluentLightTheme = {
  bg: "#F3F3F3",
  layer: "#FFFFFF",
  card: "#FBFBFB",
  border: "rgba(0, 0, 0, 0.08)",
  textPrimary: "rgba(0, 0, 0, 0.90)",
  textSecondary: "rgba(0, 0, 0, 0.61)",
  textTertiary: "rgba(0, 0, 0, 0.45)",
  accent: "#005FB8",
  textOnAccent: "#FFFFFF",
  ok: "#0F7B0F",
  danger: "#C42B1C",
} as const;
