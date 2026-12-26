/**
 * Form text for a new lens. A starter saves nothing and picks no rule; its
 * hints only move the person's own matching tags to the front.
 */
export type LensStarter = {
  description: string;
  hints: readonly string[];
  label: string;
  name: string;
};

export const BLANK_STARTER: LensStarter = {
  description: "",
  hints: [],
  label: "Blank",
  name: "",
};

export const LENS_STARTERS: readonly LensStarter[] = [
  {
    description: "How I build, test and ship software.",
    hints: [
      "api",
      "bug",
      "code",
      "coding",
      "deploy",
      "dev",
      "engineering",
      "programming",
      "repo",
      "software",
      "testing",
    ],
    label: "Coding",
    name: "Coding",
  },
  {
    description: "Projects, people and decisions at work.",
    hints: [
      "client",
      "customer",
      "job",
      "meeting",
      "office",
      "project",
      "team",
      "work",
    ],
    label: "Work",
    name: "Work",
  },
  {
    description: "Home, health, family and preferences.",
    hints: [
      "family",
      "food",
      "health",
      "hobby",
      "home",
      "personal",
      "preference",
      "travel",
    ],
    label: "Personal",
    name: "Personal",
  },
  BLANK_STARTER,
];
