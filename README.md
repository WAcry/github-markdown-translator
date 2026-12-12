# GitHub Markdown Translator

A Chrome/Brave extension that translates Markdown on GitHub and GitHub Enterprise into your language (default: Simplified Chinese). It never touches code.

It translates:

- Rendered Markdown: READMEs, Markdown files, wikis, pull request and issue descriptions, comments, and review comments.
- Markdown source diffs in pull requests, commits, and comparisons, in split and unified view.

It never sends code blocks, inline code, suggested changes, math, or diagrams to the model. In a Markdown diff, content that is not translated (code blocks, front matter, and passages that are already in your language or have no words) is repeated as it is between the translations, so you can read the translation rows alone without going back to the source lines. Each translation sits in its own Shadow DOM box under the original, so copy, "Quote reply", and editing see only the original text.

## Install

```sh
npm install
npm run build
```

Open `chrome://extensions` (or `brave://extensions`), turn on Developer mode, click **Load unpacked**, and select `dist/`.

Open the extension settings and click **Sign in with ChatGPT**. This uses the same device code sign-in as the Codex CLI and needs a ChatGPT plan with Codex access. The extension keeps its own session; it does not share tokens with the CLI.

For GitHub Enterprise, open a page on your server, click the extension icon, and click **Enable on <host>**. Or add the host in settings.

## Use

- **Alt+T** shows or hides all translations on the page.
- In a diff, the **Translation on/off** button in the file header hides the translations for that file.
- Settings: target language, model, reasoning effort, glossary, and which surfaces to translate.
- Translations are cached in the browser (IndexedDB). The same text is never translated twice with the same settings.

## How diff translation works

A diff shows source lines, not paragraphs. For each run of diff rows between hunk headers:

1. Each side (old = context + deleted lines, new = context + added lines) is split into Markdown blocks: paragraphs with hard wraps joined, headings, list items, quotes, and tables. Code fences, indented code, front matter, HTML comments, HTML-only lines, and link definitions are not translated, also when a hunk starts inside them.
2. Old and new blocks are paired. Blocks that share an unchanged line are the same passage. Other blocks pair in order by word overlap. The result is one unit per passage: unchanged, added, deleted, or modified.
3. A modified passage is translated as one old/new pair in a single request, so the two translations use the same wording where the source is the same. The extension then diffs the two translations word by word and marks what changed.
4. Code blocks, front matter, and passages that need no translation are paired the same way and rendered from the source as they are, without a request. Changed code shows both versions with the changes marked. These rows have 原 in the gutter instead of 译. A file where nothing needs translation gets no rows at all.
5. Each row goes below its passage, at the first row where no passage on either side is still open, so it never splits source lines. Rows that land at the same place keep the order of the source. In split view the old version is on the left and the new on the right.

## Develop

```sh
npm test          # unit tests for segmentation, pairing, word diff, and rendering
npm run typecheck
npm run watch     # rebuild on change
```

For local testing without signing in, put `{"access_token": "...", "account_id": "..."}` in a gitignored `dev-auth.json` at the repo root. The build copies it into `dist/`. Add `--dev-hosts=https://github.example.com` to `node build.mjs` to include an Enterprise host in the manifest.
