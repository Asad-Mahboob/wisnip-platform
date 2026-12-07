export const presentationTokens = [
  "--wp-page", "--wp-surface", "--wp-text", "--wp-muted", "--wp-border",
  "--wp-primary", "--wp-secondary", "--wp-elevated",
] as const;

export type PresentationTheme = {
  scheme: "light" | "dark";
  surface: string;
  tokens: Record<typeof presentationTokens[number], string>;
};
