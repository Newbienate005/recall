# Recall

Spaced-repetition flashcards for Windows.

Built so getting cards out of NotebookLM is one paste.

## Install

**Portable (no install):** run `Recall-Portable-1.0.1.exe`. Windows SmartScreen will warn you because the app isn't code-signed. Click **More info**, then **Run anyway**.

**Zip:** extract `Recall-1.0.1-win.zip` anywhere and run `Recall.exe`.

**Proper installer (recommended for daily use):** on a Windows PC with [Node.js](https://nodejs.org) installed, run these in this folder:

```
npm install
npm run dist
```

That produces `dist\Recall Setup 1.0.1.exe`, which adds Start Menu and desktop shortcuts and an uninstaller.

To run from source without building: `npm install` then `npm start`.

## Importing from NotebookLM

1. In your notebook's chat, ask:
   > Make 30 flashcards from my sources. Output ONLY lines in the format: question | answer. One card per line, no numbering, no headings. Use `backticks` for commands.
2. Copy the reply, open **Paste import** in Recall, and paste it in.
3. Check the preview. Red rows couldn't be parsed and yellow rows are duplicates. Fix or delete rows, then click **Import**.
4. Paste the notebook URL into the deck's **Source link** (the sliders icon next to the deck name). The deck then gets an **Open source** button.

Formats the paste box recognises: `q | a`, tab-separated (copied from a table or spreadsheet), `Q:`/`A:` blocks, `Front:`/`Back:` blocks, CSV, and markdown tables. Click **Formats and NotebookLM tips** in the app for the details.

## Keys

| Where | Key | Action |
|---|---|---|
| Anywhere (app running) | Ctrl+Shift+R | Open today's review (you can change this in Settings) |
| Study | Space / Enter | Flip |
| Study | 1 2 3 4 | Again / Hard / Good / Easy |
| Study | T | Toggle type-the-answer |
| Study | F | Flag as confusing |
| Study | E | Edit card |
| Study | Ctrl+Z or U | Undo last grade |
| Study | Esc | Exit |
| Lists | / or Ctrl+F | Search |

Search filters: `tag:exam1`, `is:flagged`, `is:due`, `is:new`, `is:reverse`. You can combine them with plain text.

## Scheduling

- New cards go through learning steps of 1 min and then 10 min. **Again** brings a card back in about a minute, in the same session.
- Graduated cards: Good gives 1 day, then the interval × ease (starting ease 2.5). Easy gives 4 days and raises ease. Hard gives ×1.2 and lowers ease.
- Forgetting a review card halves its interval, lowers ease by 0.2, and puts it back into a 10-minute relearning step.
- Each deck has its own daily limits for new cards and reviews (the sliders icon next to the deck name).
- A new day starts at 4 am.
- **Cram** ignores the schedule entirely and never changes your review dates.

## Background behaviour

Closing the window keeps Recall running in the system tray, so the daily reminder and the global shortcut keep working. Right-click the tray icon to quit. By default Recall also starts hidden in the tray when you sign in to Windows. You can turn either of these off in Settings, but then you get no reminders while the app is closed.

## Data & permissions

- Everything is saved locally to `%APPDATA%\Recall\recall-data.json`, with a `.bak` copy of the previous save.
- The UI is sandboxed with no Node or file system access. Recall never runs shell or terminal commands.
- File access happens only through standard Open and Save dialogs, for CSV import and export. The app explains this before the first use.
- On first run Recall creates a Start Menu shortcut. Windows won't display notifications for an app without one.

## Development

`npm test` runs the parser, scheduler and formatter unit tests.
