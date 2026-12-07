---
name: paper-viz-canvas
description: Open and drive the Paper Canvas infinite-canvas paper reader (MCP App) to read arXiv or local LaTeX papers, explore pre-generated formula derivation chains, translate paragraphs into Chinese using the client model, and sync reading notes. Use when the user wants to read a paper interactively, load an arXiv paper, inspect pi0.5 formula derivations, translate paper sections, or review/save notes on the paper canvas.
---

# Paper Canvas (`paper-viz`)

Use the `paper-viz` MCP tools to open the interactive pure-white infinite-canvas paper reader in the Antigravity side pane or full-page view, load LaTeX papers directly from arXiv or local disk, translate English paragraphs using the client's own AI model (no DeepSeek API key required), and synchronize reading notes with the canvas.

## Tool Guide

- **Open or navigate the canvas (`open_paper_canvas`)**:
  - Call with `{}` to open the last-read paper (or the built-in π0.5 derivation guide).
  - Pass `formula_id` (`F1`–`F9`) to immediately expand a formula derivation chain, or `section` (e.g. `"Method"`) to uncollapse and scroll to that section.
- **Load a paper (`load_arxiv_paper`)**:
  - Pass `arxiv_id` (e.g. `"2504.16054"` or `"https://arxiv.org/abs/2504.16054"`) to download and extract the official arXiv LaTeX source automatically, OR pass `file_path` for a local `.tex` file.
  - The tool persists the source to disk and updates the open Paper Canvas UI automatically.
- **Client-model EN→ZH translation (`get_untranslated_units`, `save_translations`)**:
  - When the user clicks `T`/`F` in Paper Canvas (sending `【来自论文白板 · 客户端 AI 中英互译请求】`), or asks in chat to translate a section/paper:
    1. If unit texts are not already in the user's message, call `get_untranslated_units` (`paper_hash`, optional `section`, optional `limit`) to get exact `[unit_id]` paragraphs.
    2. Translate each paragraph into crisp, accurate Chinese while **preserving every original `$...$` LaTeX formula, reference number, and technical identifier untouched**.
    3. Call `save_translations({ paper_hash, translations: { "<unit_id>": "<中文译文>", ... } })` so Paper Canvas automatically syncs the Chinese text in place!
    4. If the user initiated translation from chat rather than from the canvas `T`/`F` button, also call `open_paper_canvas({ paper_hash })` so the open pane refreshes immediately. Keep the chat reply to one concise confirmation sentence.
- **Read paper text & derivations without opening UI**:
  - Use `list_papers` to list cached papers and annotation counts.
  - Use `read_paper_section` with `section` (keyword or 1-based section index) to inspect cleaned prose and raw LaTeX equations.
  - Use `get_derivation_chain` to fetch built-in π0.5 step-by-step derivations (`F1`–`F9`).
- **Sync notes (`list_notes`, `save_note`)**:
  - Use `list_notes` to export excerpt notes, paper-surface free text annotations, and AI Q&A threads as Markdown.
  - Use `save_note` to append a structured takeaway note directly onto the paper's disk-backed canvas.

## Tips

- When the user selects text from the 30s overview, section summaries, comparison tables, or formula cards and asks for detailed analysis (`【来自论文白板 · ...】`), use `read_paper_section` / `get_derivation_chain` if needed to ground the explanation in the full paper's architecture, equations, and experiments.
- Never paste raw `.tex` dumps back into chat when the user just wants the canvas opened — `open_paper_canvas` and `load_arxiv_paper` already feed the UI via disk-backed app-only tools.
