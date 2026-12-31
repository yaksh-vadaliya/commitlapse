# Commitlapse

`commitlapse` plays a Git project's history like a video in your terminal. Files appear, grow, shrink and disappear as commits go by. It is written in [Blood](https://github.com/anomalyco/blood).

![commitlapse playing the history of Express](web/public/gittime.gif)

**[Try it in your browser](https://commitlapse.vercel.app)**

The browser player opens an exported history without uploading it.

This repository has three parts: `commitlapse/` is the terminal program, `web/` is the browser player, and `server/` is an optional service that plays public GitHub links.

## Install

You need a Mac with Apple Silicon, macOS 15 or newer, the Xcode Command Line Tools, and Blood 0.0.26.

```sh
cd commitlapse
blood build commitlapse.main -o commitlapse
./commitlapse ~/code/some-project
```

## Use

```sh
commitlapse                      # play the repository in this folder
commitlapse path/to/repo --fast  # skip line counts
commitlapse --max 500            # only the newest 500 commits
commitlapse log --stat           # the same history as text
commitlapse export -o app.commitlapse.gz
```

| Key | Action |
|---|---|
| Space | Play or pause |
| ← → | Previous or next commit |
| + - | Faster or slower |
| Home End | First or last commit |
| h | Largest files, or hotspots (changed by the most commits) |
| f | Folders, by number of files |
| s | Next big moment: biggest addition, busiest week, longest gap, new contributors |
| / | Jump to a date (`2024`, `2024-03`) or a file. Tab then goes between its first and last commit |
| q | Quit |

Good to know:

- Only the main line is followed (`--first-parent`), so merges don't make the story jump.
- A rename shows as a delete and an add.
- With more than 12 contributors, story mode stops only at milestones: the first 5, then the 10th, 25th, 50th and so on.
- With `--max`, or in a shallow clone, the first frame holds every file that already existed.
- The program never uses the network. Its `package.blood` doesn't ask for that permission, so the compiler would refuse it. (It can run `git`, with downloading switched off.)

## Browser player

```sh
cd web
npm install
npm run dev
```

Drop an exported file on the page. "Save as video" plays the replay from the start and saves it as a video file, all in the browser. The page's security policy blocks connections to any other site. Commits are grouped by day, week or month so that any project plays in about 90 seconds. `web/public/demos` holds Express, React and VS Code.

Older exports end in `.gittime` and still open. An exported file contains file names, author names and commit messages. Treat it as private if the project is. The format is described in [commitlapse/export.blood](commitlapse/export.blood).

## Public GitHub links

The server in `server/` lets people paste a link instead of exporting. It needs Docker with Compose. The first build takes a few minutes.

```sh
server/setup.sh                                               # once: writes server/.env with random passwords
docker compose -f server/compose.yaml up --build --detach     # then open http://localhost:8080
docker compose -f server/compose.yaml down                    # stop, and keep the saved replays
```

How a link becomes a replay:

1. The API checks the link, asks GitHub for the latest commit, and answers at once when that version is saved.
2. Otherwise it adds a job to the queue in PostgreSQL.
3. The dispatcher starts a new container, which makes a light clone, runs `commitlapse export` and prints the result.
4. The dispatcher saves that in S3-compatible storage and removes the container and its disk.

A job container is not root, can't write to its system, has no passwords, and can reach nothing but github.com, through a proxy. Nothing from a repository is ever run.

| Limit | Default | Setting in `server/.env` |
|---|---|---|
| Download | 3 GB, or 500 MB with line counts | `MAX_MB_FAST`, `MAX_MB_LINES` |
| Time for a job | 10 minutes | `JOB_SECONDS` |
| Jobs running at once | 2, and 1 for each visitor | `JOBS_AT_ONCE` |
| Memory for a job | 1500 MB | `JOB_MEMORY` |
| Requests from a visitor | 20 a minute | `ASKS_PER_MINUTE` |

Before opening it to the internet:

- Put a web server with HTTPS in front, and set `TRUST_PROXY=true` so that visitors are told apart. Only do that when nobody can reach the API directly.
- Run it on a machine of its own. The dispatcher controls Docker, which is as powerful as root there.
- Run one dispatcher only.
- A saved replay stays open to anyone with its link until nobody has opened it for 30 days, even if the repository becomes private meanwhile.

## On Vercel

The live site needs no server of its own. Two functions in `web/vercel` do the same job in one step: one finds a project's latest commit, the other downloads the history, reads it and answers with the replay. Vercel keeps each version, so it is read only once.

```sh
cd web && npm ci && npx astro build && node vercel/build.mjs   # packs everything into .vercel/output
```

A function has a small disk, so projects over 440 MB (200 MB with line counts) are refused there. On a host with neither the functions nor the server, the box for links hides itself and exported files still open.

## Two readers

`commitlapse` reads history with Blood's own `git` library, or by running `git log` and parsing it. By default it uses the library for small repositories, and `git` when a pack is over 8 MB or the library can't open the repository. `--reader blood` or `--reader git` forces one.

Measured on 30 December 2026 on an Apple Silicon Mac, exporting from local clones:

| Repository | Main-line commits | Mode | `git` reader | Blood reader | Exported file, gzipped |
|---|---|---|---|---|---|
| Express | 3,931 | Line counts | 0.3 s | 1.1 s | 0.1 MB |
| React | 15,132 | Fast | 0.5 s | 9.6 s | 0.8 MB |
| React | 15,132 | Line counts | 5.3 s | 52.8 s | 1.0 MB |
| VS Code | 89,709 | Fast | 4.3 s, 656 MB of memory | 74 s, 255 MB (reading only) | 4.6 MB |

The library can read light clones (`--filter=blob:none`). It is slow on large packs because it reads them through one 256 KB window, which it reloads whenever a delta points elsewhere. Nearly all of that time is spent in the system, not in Blood code.

## Tests

```sh
cd commitlapse && blood test && blood check   # 46 tests, some over random histories
cd web && npm test                        # 17 tests
tests/edge_cases.sh                       # builds awkward repositories and compares with git
tests/check_repo.py commitlapse/commitlapse REPO  # compares any repository with git
cd server && npm install && npm test      # 7 tests
node tests/check_function.mjs commitlapse/commitlapse OWNER/NAME  # the website's function against the program
server/test/limits.sh                     # makes the running server hit every limit
```

On Express and React, every commit, every net line change and every final file size matches Git.

## How it differs from Gource

[Gource](https://gource.io) draws a project as a moving tree with people flying around it, in its own window. It shows activity well. `commitlapse` shows amounts: which files are largest, by exact line count, at any commit. It runs in a terminal, steps backwards, jumps to a file or date, and picks out the big moments.

## Notes on Blood

Good:

- Permissions are part of the build. Adding a network call would mean changing `package.blood`.
- The checker's messages usually name the fix. It caught every borrowed value that would have outlived its owner.
- Property tests over random histories are built in, and compiling is quick.
- `tui.TestApp` tests the whole window without a terminal.

Less good:

- The `git` library is slow on packs over 8 MB, has no rename detection, and shortens a commit subject that spans several lines.
- Version 0.0.x changes often, so the compiler is pinned.
- Few tutorials exist. The guides in the Blood repository and `blood guide` were the best source.

## Not built yet

- Private repositories through a GitHub App and share links with an expiry date. The GitHub App needs an account to own it and a private key.
- Splitting a timeline into pieces, and updating a saved one with only its new commits. The whole of VS Code is 4.6 MB and is read again in seconds, so neither was needed.
