export type Effort = "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

export interface Settings {
  /** Master switch. When false, pages are left as they are. */
  enabled: boolean;
  /** Target language, written the way it should appear in the prompt. */
  targetLanguage: string;
  model: string;
  effort: Effort;
  /** One entry per line: "term = translation", or "term" to keep it as is. */
  glossary: string;
  /** Rendered Markdown: README, .md files, wiki pages. */
  translateDocs: boolean;
  /** PR and issue descriptions, comments, and review threads. */
  translateComments: boolean;
  /** Source diffs of Markdown files in pull requests, commits, and compare views. */
  translateDiffs: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  targetLanguage: "简体中文",
  model: "gpt-6.2-sol",
  effort: "medium",
  glossary: "",
  translateDocs: true,
  translateComments: true,
  translateDiffs: true,
};

export const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max", "ultra"];

export async function loadSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.sync.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings ?? {}) };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await loadSettings()), ...patch };
  await chrome.storage.sync.set({ settings: next });
  return next;
}
