# Data Plan

## Context provenance
- Prior user statement, translated: keep the current project fully Chinese, clone its current code into another project, and make that clone the English version.
- Prior user statement, translated: functionality must be exactly the same as the current project.
- Prior user statement, translated: change the project interface and its documentation entirely into English.
- Prior user statement, translated: use the latter proposed name, TalkCanvas.

## Tested sources
### Existing the Chinese original source tree
**Used by**: the entire cloned client, server actions, schema and migrations
**Test command**: `find client/src server/src drizzle -type f -printf '%p %s\n' | sort; cat package.json; cat space.json` in `~/workspace/ts-spaces/tu-hua-ban`
**Sample output**: slug `tu-hua-ban`, the Chinese original name, client modules including App, AssetManager, AudioBoard, Help, LiveVideo, PhotoBoard, ThreeBoard and VoicePacks; server actions/schema/blockScene; migrations 0001-0014; dependencies @jaames/iro 5.5.2, three 0.187.0, @types/three 0.187.0, wavesurfer.js 7.9.5
**Processing**: copy source and migrations before editing; keep TalkCanvas space.json and icon; do not copy app.db or blobs because the request asks to clone current code, not saved data; translate user-facing strings, help/documentation, default names, prompts, errors and comments while preserving identifiers, stored enum values where changing them could break behavior, file formats and logic. Audit remaining CJK text and distinguish unavoidable compatibility/language-detection tokens from visible copy.

## Agent-task sources
### Existing request-time Muse tasks
**Delivered by**: cloned server actions using ctx.agent.spawnTask / ctx.inference / media tools exactly as in the original
**Checked with**: source inspection of the working original; no new external source or seed data is introduced. User-requested web/audio/image work remains request-time and honest-error based.

## Long-term data behavior
- **Refresh policy**: no new schedule; preserve the original in-app polling, invalidation and request-time task behavior.
- **Growth**: a fresh TalkCanvas database created by cloned migrations; user-created drawings, media, folders and settings only.
- **Ordering**: unchanged from the Chinese original.
- **Time semantics**: unchanged from the Chinese original, with English labels/formatting where user-facing.

## Rejected approaches
- **Tried**: rebuilding a simplified English board or adding a language toggle to the original.
  **Why rejected**: the user explicitly chose a separate cloned project with identical functions and asked that the current project remain fully Chinese.
