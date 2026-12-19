# TalkCanvas · User Guide

TalkCanvas is an English-language creation board that runs as a Muse space: talk with Muse while you sketch, make pixel art, build 3D, and generate images, video and audio, with all assets managed in one place. It suits learning game development, making small-game assets, and sketching ideas. The original is the universal version: one project auto-adapts to iPhone, iPad, iPad Pro, Mac and Android phones — no per-device clones. Data lives on the cloud machine of your own Muse account; different accounts do not share drawings. A dynamic space has no public share link; to let someone else use it, send them this repository and rebuild it in their own Muse account.

Current version: v4.6 (2026-12-19).

## Usage scenario: talk while you draw, Muse sees the same picture

This board is designed to be **used together with Muse**, not alone: you speak to Muse by voice while drawing, building, selecting and editing on the board at the same time. Muse reads the board's latest content in real time and sees exactly the same picture as your screen. Say what to change — "grab the duck on the left of the base image into a new layer", "add a bridge to this block world", "remove the background from this recording", "generate music from this description" — and Muse edits it and writes it back; the board updates automatically. No screenshots, no "send to Muse" button. Every stroke, clear, undo and tab switch syncs to the server immediately, so Muse always reads the newest state.

How to prepare this scenario:

1. In the **same Muse account**, open the board first, then start a voice chat with Muse. With both open, Settings picks this device as the controlled device by default.
2. **One device works**: board and voice chat on the same phone, talk while drawing with your finger; Muse's edits appear on the board automatically.
3. **Two devices are nicer**: open the board on a computer (Mac/Windows browser or Muse client) or iPad for a big screen and mouse/keyboard, and keep the phone beside it just for voice commands — or the other way round. Settings lets you pick the controlled device manually; Muse's new versions open automatically there, while other devices still sync content without being dragged to another tab.
4. Note: the board page cannot see which device Muse's microphone is on. If similar devices are hard to tell apart, tap "voice chat is on this device" on the one you are speaking into, or pick the controlled device manually. Muse reads board data and UI state, not screenshots, so naming the zone, layer or file you mean works best.

## One-sentence deployment

Send this whole sentence to your Muse:

> Please open my GitHub repository https://github.com/soonlink007-ui/talkcanvas and first read this README and the in-project Help/documentation in full before generating or operating anything. Then generate the "TalkCanvas" space in my own Muse account on the Meta cloud machine directly from the ready-made source in this repository (client/, server/, drizzle/) — do not rewrite it from scratch and do not rebuild it from descriptions; then test zone by zone (draw a stroke, undo, reload, undo again), keeping the interface and documents in English. When you create or replace a whole picture, you must send it in one call through the compact entrances (savePixelArtCompact / saveSketchCompact / saveVoxelSceneCompact / saveModelCompact) — never write it cell by cell, point by point, block by block or mesh number by mesh number. Follow these debugging lessons: undo history stored on the server, linkage off means never changing the other side, and mesh vertex colours must not be dropped.

The ready-made source in this repository (client/, server/, drizzle/) is generated directly inside a Muse space. The source is in Muse TypeScript space format (React client + server actions + Drizzle migrations) and depends on the Muse space runtime; a plain web server cannot run it as-is.

## Zones: features and how to use them

The tab bar is one swipeable row, in this order: Sketch, Pixel 2D, 3D, Pixel 3D, AI Image, Photos, Video, Audio, Live Video, Assets, Settings, Help. Everything is a tab, never a sub-page.

- **Sketch **: sketch on graph paper. Brush/line/rectangle/circle/curve/arrow/text/eraser/fill, layers (only the current layer is edited), box/lasso grab then grab-to-layer/move/delete/recolour; Import an image as a base layer to trace, Export PNG/JPG/WebP/GIF/BMP/SVG/PDF/PPTX. The bottom-left Tools button opens the toolbox: tap a name to use it directly, tap the small box beside it to pin it to the common-tools row.
- **Pixel 2D **: pixel art. Expandable grid, layers, symmetry, dithering, auto-outline, same-colour replace, frame animation with onion skin; PNG export stays crisp — good for game sprites.
- **3D**: smooth models. Orbit/zoom, primitives, 3D lines, STL import; export STL/3MF for printing, GLB/OBJ for game engines. Bottom-left shows the real coordinate precision.
- **Pixel 3D **: Minecraft-style block building (up to 6000 blocks), symmetry, copy top layer, select to recolour/delete/move as a group, one-tap smoothing into a smooth model. A linkage switch with 3D (on by default); off means fully independent.
- **AI Image**: describe in words, get an image. History thumbnails carry their prompts; tapping one restores it with no confirmation popup. Regenerating the same prompt is an independent entry; whatever gets replaced goes to the temp folder for 7 days. An optional linkage switch (off by default) sends the AI image into the selected sketch layer.
- **Photos **: phone camera or upload. Crop asks for confirmation before committing; rotate/flip/mosaic/blur/colour/undo; write "tell Muse how to edit" requests. Its linkage switch (off by default, mutually exclusive with the AI-image one) sends the photo into the selected sketch layer only.
- **Video **: describe motion for a drawing/AI image/photo and generate a short video; tap the cover to play, downloadable. Only the newest per source is kept, favourites exempt.
- **Audio **: a fixed-height sound list on top — original recordings, every processed version and every generated sound are separate rows; a round radio button selects exactly one, and all functions below act on the selected file. Originals are never overwritten; processed/generated results are saved as new rows and are not auto-selected. Record/upload, audition, trim/denoise, vocal separation, pitch shift, transcribe (result in its own area below the processing module), generate sound effects/music or find free commercial-use material (gear icon for generation schemes, multi-select to compare). Voice packs: select your own or a family member's speech, tick the speaker's consent, create a pack stored permanently under Assets → Audio → Voice; then pick the pack and type text to have it read aloud.
- **Live Video **: one frame every 1.5 seconds, only the latest 100 kept rolling. Muse reads the latest frame to discuss the scene — it is not a continuous live stream. Pick a frame into Photos to keep editing.
- **Assets **: nine default folders (Sketch, Pixel 2D, 3D, Pixel 3D, AI Image, Photos, Video, Audio, Live Video) plus your own folders. The temp folder auto-deletes after 7 days by default (favourites exempt); deletions go to the temp folder as a recycle bin, recoverable for 7 days. "Manage temp folder contents" can move items to their matching folders in one tap. Works are one row each, sortable/filterable; select to copy/move/delete, duplicate names are asked one by one, whole folders can merge, and ZIP download is the real backup.
- **Settings **: online devices and the controlled-device choice (default: the device with both voice chat and the board open), font size, etc. Several devices on one account sync content; each keeps its own tab and viewpoint.
- **Help **: per-zone instructions and version history.

General rules: everything autosaves; undo history is stored on the server and survives reloads; clear-and-reset first parks the old work in the temp folder; favouriting only prevents auto-deletion and is not a backup — download a ZIP for that. History (in Sketch / Pixel 2D / 3D / Pixel 3D) is one shared panel: opening it keeps the original tab highlighted, and the "‹ Back to …" button at the top left returns you to the zone and state you came from if you pick nothing; picking an entry opens it in that entry's own zone.

## For Muse: sending a whole picture (v4.6 compact entrances)

Before generating or operating this board, Muse must read this README and the in-project Help in full. When Muse creates or replaces a whole picture, it must use the compact entrances and send the whole picture in one call — the server expands the compact data into the full document:

- **Pixel 2D — `savePixelArtCompact`**: a palette (single character → `#rrggbb`, `.` = transparent) plus `rows`, one character string per row (a 32×32 picture is about 1 KB).
- **Sketch — `saveSketchCompact`**: compact shapes (path strings, circles, rectangles, text); the server samples curves and fills closed shapes. Can add a layer to the original or replace one layer only.
- **Pixel 3D — `saveVoxelSceneCompact`**: range `fills` (one item fills a whole slab; `hollow` keeps only the shell) and/or per-layer character maps, expanded to blocks server-side; the 3D/Pixel 3D linkage rules still apply.
- **3D — `saveModelCompact`**: parametric parts (primitives with position/size/colour) expanded to a mesh server-side.

Why: writing a full document cell by cell, point by point, block by block or mesh number by mesh number is slow and can exceed output limits (a 32×32 pixel picture written out in full is ~16 KB and failed twice in practice). The compact form is a small file's worth of data sent once. Save rules are unchanged: a new version is created, the original is untouched, it stays in the original's folder (brand-new work goes to the temp folder), all devices sync, and the controlled device opens the matching zone automatically. AI Image (a prompt) and Photos/Video/Audio (whole files) never had this problem.

## File guide

- `README.md`: this user guide.
- `client/src/`: frontend source; `server/src/`: server actions and schema; `drizzle/`: database migrations; `DATA-PLAN.md`: data and version evolution notes; `space.json`, `package.json`: space and dependency config.

This repository contains no user drawings, photos, audio, databases or secrets; binary files such as the icon are not included in the source snapshot.

## Caveats

- Voice-pack creation and storage are sandbox-verified, but real cloud synthesis (reading text aloud) has not been verified end to end: a pack contains a short processed reference clip (synthesis tools recognise the speaker from it), the first synthesis may need to install tools and take a while, and failures are reported honestly — generic pitch shifting is never passed off as the voice. Extracting a voice requires the speaker's consent.
- Audio generation schemes (six for music, five for sound effects) are verified for settings and grouping only; real cloud generation has not been auditioned scheme by scheme yet.
- Several recent features are sandbox-verified but not each confirmed on a real device; after rebuilding, test zone by zone on a real phone (draw a stroke → undo → reload → undo again is the basic check).
- For free commercial-use material, verify the licence on the source page (CC0/CC-BY or explicit commercial use); if it cannot be verified, do not use it.
