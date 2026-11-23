/** The only sites the extension can ever ask for, each requested when the writer turns it on. */
export const SITES = {
  gmail: "https://mail.google.com/*",
  linkedin: "https://www.linkedin.com/*",
  x: "https://x.com/*",
} as const;
export type Site = keyof typeof SITES;
