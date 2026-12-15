# WordBot Diamond v8.7 beta

A browser-console Wordle solver. The primary script is [wordbot-v6.js](./wordbot-v6.js); the filename is retained for compatibility.

## Run

1. Open a supported Wordle board.
2. Open the browser DevTools Console.
3. Paste the complete contents of [wordbot-v6.js](./wordbot-v6.js).
4. Wait for the answer and guess dictionaries to load.

The script creates a draggable control panel. It reads the board, filters possible answers, ranks guesses, and can type verified guesses when you choose Step or Auto-Solve.

## v8.7 beta

- Adaptive opening, midgame, and endgame ranking profiles.
- Adaptive opening selection and persistent strategy memory.
- Duplicate-aware Wordle feedback and candidate filtering.
- Worker-based ranking, bounded beam lookahead, and time-limited recursive search.
- Decision transparency: ranked guesses include entropy, expected remaining candidates, worst bucket, and additional split/coverage metrics.
- Strategy Coach for positions with a manageable candidate pool.
- Opening benchmark across the full active answer set by default; sample limits are opt-in.
- Full answer-set accuracy comparison and uncapped local benchmark/decision history (subject to browser storage quota).
- Historical answer archive merged into the active candidate pool.
- Verified key-by-key typing; the script checks each character before submitting.

## Diamond ELO Arena

Use **Run Diamond ELO Arena** in the panel, or run:

```js
WordBot.benchmarkOpenings({ applyBest: true })
```

The Arena benchmarks a set of opening words against the same answer set. By default it uses every answer in the active dataset; pass `limit` only when you deliberately want a smaller sample.

- **Word ELO** starts at 1500 for each word. Pairwise results update ratings using win rate and average guesses including a loss penalty.
- **System ELO** starts at 1500 and updates from the solver's aggregate benchmark performance.
- Word ELO is used as a final tie-breaker after the solver's main strategy metrics, so it does not override a meaningful entropy, expected-size, worst-case, or lookahead advantage.
- Ratings are saved in browser localStorage. They are local to that browser profile and are not shared between users.
- Words that have not been included in an Arena benchmark remain at 1500.
- System ELO is a local progress indicator, not a globally calibrated rating across different answer sets or devices.

Console access:

```js
WordBot.elo.system
WordBot.elo.matches
WordBot.elo.words
WordBot.elo.getWord("salet")
WordBot.elo.reset()
```

## Console API

- `WordBot.suggest()` — get the current recommended guess.
- `WordBot.step()` — enter the next recommended guess.
- `WordBot.autoSolve()` — run the solver.
- `WordBot.benchmarkOpenings()` — compare opening words across the full active answer set and update ELO. Use `{ limit: 500 }` for a deliberate smaller sample.
- `WordBot.benchmark()` — compare the configured strategy across the full active answer set. Use `{ limit: 500 }` for a deliberate smaller sample.
- `WordBot.benchmarkSpeed({ durationMs: 49000 })` — measure full-game throughput.
- `WordBot.calibrate({ samples: 40 })` — inspect score calibration.
- `WordBot.strategyCoach()` — inspect the current position's strategic recommendation.
- `WordBot.selfTest()` — run built-in regression tests.
- `WordBot.decisionHistory`, `WordBot.rankings`, `WordBot.candidates`, `WordBot.answerBook`
- `WordBot.destroy()` — stop the solver and remove the panel.

## Configuration

The `CFG` object near the top of the script controls:

- `opening`, `adaptiveOpeningEnabled`, and `adaptiveStrategyEnabled`
- `strategy`, `averageWeight`, and `worstWeighting`
- `searchDepth`, `searchTimeMs`, `searchRootTopK`, and `exactCandidateLimit`
- `beamLookaheadEnabled`, `beamCandidateLimit`, and related beam limits
- `workerCount` (1–4)
- `typingMode` and verified typing timing

## Verification and limitations

- The v8.7 beta source passed a JavaScript syntax parse check after this update.
- Built-in regression checks are available through `WordBot.selfTest()`; a live NYT session test was not performed as part of this update.
- Benchmarks use the complete active answer set by default. Explicit `limit` options allow smaller diagnostic runs. Full local histories can eventually encounter browser localStorage quota limits; export or reset browser data if storage fills.
- Search timeouts, worker budgets, beam widths, and top-K ranking remain configurable compute safeguards; they are not historical-statistics caps. Removing them entirely could freeze the page. Lookahead is not a proof of globally optimal Wordle play.
- The active answer pool and historical archive are maintained data sources, not an official NYT guarantee.
- Synthetic keyboard input can be blocked by a site's interface. The solver verifies typed characters and stops rather than submitting an incomplete row.

## Data files

- `wordle-answer-book.json` — active answer pool.
- `wordle-historical-answers.json` — historical answer data.

The script loads these files from this repository's `main` branch.
