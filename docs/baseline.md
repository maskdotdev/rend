# Record a baseline

`tools/baseline.mjs` ties one source tree to what its games do without a window. Use it before and after an engine change. It needs the tools of a web export: Node.js 22.16 or newer, Clang, wasm-ld and Bun. It opens no browser or window and changes no source.

```sh
node tools/baseline.mjs
node tools/baseline.mjs --verify .rend/qa/baseline/FOLDER/report.json
node tools/baseline.mjs --against .rend/qa/baseline/FOLDER/report.json
```

The first command plays 1,000 seeds of Quiver and Riftfall with two policies each, once to warm up and three more times to measure, with the same number of workers. It builds each game's worker from nothing before the first run, so no cached build is measured. Then it checks the results in WebAssembly and exports Quiver as an offline web page. Choose others with `--play GAME:POLICY`, which can be repeated, `--export GAME`, `--seed`, `--trials`, `--ticks`, `--jobs` and `--repeats`. Run it with nothing else busy on the computer.

Everything goes to a new private folder in `.rend/qa/baseline/`, or `--out DIR`. Git ignores `.rend/`. `report.json` holds paths and details of your computer, so look through it before you share it.

| Field | What it says |
| --- | --- |
| `identity` | Commit, changed and untracked files with a hash of their contents, hash of the Blood compiler, versions of Clang and the linker, build flags, target |
| `simulations` | Outcome, ticks and world hash of every seed, the hash of the rules, the build time of the worker, and wall time, CPU time and memory of the warmup and each repeat. `summary` has the median, both ends and the spread of the repeats. `recordings` has the first seed and the first loss, played again in WebAssembly and replayed |
| `export` | Exact bytes of the finished page and its parts, its limit, and the hash of a headless run of its module |
| `platforms`, `unmeasured` | What this command did not run or cannot measure |

**Memory** is the peak resident size of the native worker process with all its jobs. It includes the result rows of every seed and the text printed from them, so it grows with `--trials`. Compare it only between runs of the same settings. It is not the memory of one world, nor GPU, browser or device memory.

**Time** is measured inside the worker. It leaves out builds, process start and printing. CPU time adds up all threads. The spread is the distance between the fastest and slowest repeat as a share of the median. Neither has a threshold until enough runs on one computer show the usual spread. `--against` names what differs between two computers. Do not compare their time or memory.

**Bytes** of the parts add up to the page. Tags and comments count as markup. Rules, engine and art share one compressed bundle in the page, so the report does not split them.

## What fails

The command exits with 1 and names the seed, file or limit. A run that got as far as playing still writes its report, with `passed` false.

- A repeat, WebAssembly or a replay ends in another world.
- A worker's totals disagree with its rows, or its times are impossible.
- `--against` or `--verify` gets a report that failed or lacks a result.
- The sources or tools change during the run.
- The page reaches the game's `downloadLimit`, or a smaller `--max-download BYTES`.
- `--against` finds a seed that ends differently from the earlier report. It shows changes of bytes, time and memory without judging them.
- `--verify` finds an edited report, other sources, another compiler, a changed recording or page, or a seed that ends differently.

The seal in a report finds edits. It is no signature, since anyone can compute it. `--verify` therefore also compares the checkout and plays every seed again.

An intended change of the rules also fails `--against`. Review the named seed, then record a new baseline.

`node --test tests/baseline.mjs` plants these faults: a worker that answers differently, one changed tick, a page over its limit, and a false identity and result.
