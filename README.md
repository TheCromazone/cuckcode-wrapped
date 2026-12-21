# CuckCode Wrapped

Your year of watching models write your code, told back to you the way a streaming app would tell you about your taste in music.

It reads the logs your coding agents already keep on your machine, adds them up across every harness and every lab, and plays the result as a story: how many tokens went through, what they would have cost, which models did the work, what you said to them at 2am, and what you have to show for it. Then it gives you a four-letter type and a poster.

<p>
  <img src="docs/hello.jpg" width="19%" alt="Opening page: You watched." />
  <img src="docs/tokens.jpg" width="19%" alt="A token count of 4.35 billion" />
  <img src="docs/models.jpg" width="19%" alt="A ranked list of top models" />
  <img src="docs/conduct.jpg" width="19%" alt="134 prompts began with the word no" />
  <img src="docs/card.jpg" width="19%" alt="A trading card for the type NASX, Night-Shift Spectator" />
</p>

The pictures use the built-in sample data. Nobody's real year is in this repository.

## Run it

```bash
npx github:TheCromazone/cuckcode-wrapped
```

You need Node 20 or newer (22.5 or newer to read the tools that store sessions in SQLite). It scans, then opens `http://127.0.0.1:4747`. Reloading the page replays the last scan; **Rescan** in the top corner, or the R key, reads everything again. Arrow keys, a tap, a swipe or the scroll wheel turn the page.

To look before you scan:

```bash
npx github:TheCromazone/cuckcode-wrapped --demo
```

## What it reads

| Harness | Where it looks | Reader |
| --- | --- | --- |
| Claude Code | `~/.claude/projects` | checked against real logs |
| Codex, CLI and app | `~/.codex/sessions`, `archived_sessions` | checked against real logs |
| Antigravity | `~/.gemini/antigravity` | checked against real logs |
| Gemini CLI | `~/.gemini/tmp` | written from format notes |
| OpenCode | `~/.local/share/opencode` | written from format notes |
| GitHub Copilot CLI | `~/.copilot/session-state` | written from format notes |
| Cline, Roo Code, Kilo Code | the editor's extension storage, `~/.cline` | written from format notes |
| Pi | `~/.pi/agent/sessions` | written from format notes |
| Qwen Code | `~/.qwen/projects` | written from format notes |
| Amp | `~/.local/share/amp/threads` | written from format notes |
| Goose | `~/.local/share/goose/sessions` | written from format notes |

"Written from format notes" means the reader passes its tests against invented fixtures but has not met a real log yet. If one is wrong for you, the fixture in `test/` is the place to show how.

It also looks at:

- **Open models at home.** Ollama, LM Studio, the Hugging Face cache, llama.cpp's cache and loose `.gguf` files. Names and sizes only.
- **Git.** The history of the folders you worked in, to count commits and how many carry an agent's co-author line.
- **GitHub.** If the `gh` CLI is signed in, one query for your contribution and repository counts.

## What stays on your machine

Everything.

- The server listens on `127.0.0.1` only and refuses requests from any other host or site.
- Two things touch the network: the page loads its two typefaces from Google Fonts, and the optional `gh` query goes to GitHub. `--no-github` skips the second. Nothing else is sent anywhere, and there is no telemetry.
- It never opens a credentials file.
- Harnesses delete old logs (Claude Code keeps about a month). So that a year can still be a year, each scan saves a summary of every session to `~/.cuckcode-wrapped/archive-<year>.json`, readable only by you: the counts, the folder, the session's title and the first 140 characters of its opening prompt. `--no-archive` turns that off; deleting the folder forgets it. An archive that cannot be read is renamed to `.bak`, never overwritten.
- The poster holds your type, your top models, your top project names and three figures. One page of the story quotes your own opening prompt back to you; that page is never drawn on the poster.

## About the numbers

- **Tokens** include cache reads, which is most of them. That is what the second page is about.
- **Cost is list price**, not what you paid. Claude models use Anthropic's published rates, everything else a snapshot of [LiteLLM's price list](https://github.com/BerriAI/litellm) (`npm run update-prices` refreshes it). On a subscription you paid less. Models running on your own machine cost nothing. A model with no known price counts as zero unless the harness wrote down a cost itself, and an archived session is priced again once its model is on the list.
- **Hours watched** is active time: gaps longer than five minutes are not counted.
- **Words you typed** counts at most 300 words of any one prompt, on the theory that you pasted the rest.
- **The year** is the calendar year in your local time. `--year 2025` picks another, `--all` takes everything on disk and every year in the archive.

## Options

```text
--year <yyyy>   wrap a specific year (default: this year)
--all           wrap everything on disk, whatever the year
--demo          use invented sample data instead of yours
--json          print the numbers as JSON and exit
--port <n>      port for the local page (default: 4747)
--no-open       do not open the browser
--no-git        skip local git history
--no-github     skip the GitHub CLI lookup
--no-archive    do not keep or read session summaries
```

`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_DATA_DIR`, `OPENCODE_DATA_DIR`, `COPILOT_HOME`, `CLINE_DATA_DIR`, `PI_AGENT_DIR`, `QWEN_DATA_DIR`, `AMP_DATA_DIR` and `ANTIGRAVITY_DATA_DIR` point a reader somewhere else.

## The four letters

| | | |
| --- | --- | --- |
| **N** Nocturnal | **D** Diurnal | a quarter or more of your prompts between 10pm and 5am |
| **A** Absentee | **M** Micromanager | twelve or more tool calls for every prompt you send |
| **F** Faithful | **S** Serial | 85% or more of your tokens with one lab |
| **X** Maximalist | **E** Economical | 60% or more of your tokens on flagship models |

Sixteen types. None of them is a compliment.

## Adding a harness

A reader is one file in `src/sources/` that exports `{ id, name, verified, roots(), scan() }`. `scan` turns that tool's logs into the shared session shape using the helpers in `src/session.mjs` (`newSession`, `addTurn`, `recordPrompt`, `recordTool`), and nothing downstream needs to know the tool exists. Add it to `src/sources/index.mjs`, add a fixture to `test/`, and it shows up in the story.

```bash
npm test
```

```bash
node bin/cuckcode-wrapped.mjs --demo
```

There are no dependencies to install.

## Credits

- The page grammar (one frame, one colour per chapter, a count that climbs, a list that takes turns, a card that flips) follows [a study of Wrapped's design language](https://github.com/Dhaiwat10/spotify-wrapped-design-language). The colours, type, art and words here are this project's own.
- Built to the craft rules in [impeccable](https://github.com/pbakaus/impeccable) and [taste-skill](https://github.com/Leonxlnx/taste-skill).
- Several log formats were worked out from [ccusage](https://github.com/ryoppippi/ccusage)'s notes.
- Typefaces: Archivo and Figtree, both under the SIL Open Font License.

A parody. Not affiliated with or endorsed by Anthropic, OpenAI, Google, GitHub, Spotify or anyone else named in your logs.

MIT licensed.
