# FrameSketch

An app for drawing concept art frame by frame, timing each frame, recording
voice-over from your microphone, adding captions and exporting a video.

No build step and no dependencies.

## Use it online (phones, tablets, any computer)

Open the GitHub Pages site: **https://tylernicastro.github.io/FrameSketch/**

Nothing to install. Projects are saved in that browser on that device (IndexedDB). On a phone
you can *Add to Home Screen* to use it like an app; it keeps working offline after the first visit.

**Moving a project to another device** – select it on the home screen and press **Export**. It
packs every save, drawing and audio clip into one compressed `.fsk` file, which you can:
- **Share…** (phones): AirDrop, Messages, email, Drive, Discord, … (on phones that won't share
  unknown file types it is sent as a `.fsk.txt` holding the same project as text),
- **Download file**, or
- **Copy as text** and paste it into a note, chat or email (best for small projects).

A whole folder can be exported the same way (see *Playing a whole folder*).

On the other device press **Import…** and choose the file or paste the text. You can also drop a
file onto the home screen or paste project text there. Older `.framesketch.json` backups still import.

**Touch screens** – one finger draws; two fingers pinch to zoom and drag to pan; a quick
two-finger tap undoes and a three-finger tap redoes. The floating bar under the canvas has
undo / redo, previous / next frame, brush size and color. **☰ Panels** opens the color, tool
and layer panels. When you draw with a pen, fingers switch to panning so your palm can rest on
the screen (Brush → *Draw with finger* changes it). **Share video** opens the share sheet.

**Auto-save** (on by default, in the top bar) saves a few seconds after each change and whenever
you switch away from the app, so a phone closing the tab in the background doesn't lose work.
Press **?** for all shortcuts.

The site is GitHub Pages serving this repository's `main` branch (*Settings → Pages → Deploy
from a branch → main / root*). The root `index.html` forwards to the app in `app/`, and
`.nojekyll` stops GitHub from turning this README into the home page. Every push updates the site.

## Run locally (projects saved as files)

- **Windows:** double-click `start.bat` (or run `py server.py`)
- **macOS / Linux:** `./start.sh` (or `python3 server.py`)

Your browser opens at <http://localhost:8765>. Options:

| Env var             | Default  | Purpose                          |
| ------------------- | -------- | -------------------------------- |
| `FRAMESKETCH_PORT`  | `8765`   | Port to serve on                 |
| `FRAMESKETCH_DATA`  | `./data` | Folder where projects are stored |

Pass `--no-browser` to skip opening a browser tab.

With the local server, projects are files in `data/` and **Copy video** puts the video file on
the clipboard. Without it (the online version), projects stay in the browser and the button
becomes **Share video** on phones and **Save video** (download) on computers. Export / Import
move projects between the two.

## Features

**Projects & saves** – many projects, each with many saves. Open, rename,
duplicate and delete both projects and saves from the home screen. In the editor,
*Save* (Ctrl+S) overwrites the current save and *Save as new* (Ctrl+Shift+S)
creates another save in the same project.

**Folders & sorting** – *+ Folder* makes a folder (inside the selected folder, so folders can
nest). Drag a row by its ⠿ handle: drop it on the top or bottom edge of another row to put it
above or below, or on the middle of a folder to put it inside. **Move…** does the same from a list
(handy on small screens), and Alt+↑ / Alt+↓ nudges the selected item. New, imported and
duplicated projects go into the folder you're in. Deleting a folder never deletes projects: what's
inside moves up a level. **Sort** by *Custom order* (your arrangement), *Name*, *Last modified*
or *Length* (the latest save's running time); the button next to it reverses the order (Z → A,
oldest first, shortest first…). With any sort but custom order, folders stay on top; a folder's
date is its newest project and its length the total of its projects. Arranging by drag switches
back to custom order. The sort is remembered per device; the folders are stored with the projects.

**Playing a whole folder** – select a folder and press **▶ Play**. Its projects (each one a scene,
subfolders included) play one after the other in the folder's *custom order*, whatever sort the list
shows. It is the normal editor with every drawing, caption, frame and audio tool: stop anywhere and
edit the scene you're in. The strip above the frames lists the scenes. Click one to go to it (while
playing, it plays on from there), or use Page Up / Page Down; stepping past a scene's last frame
opens the next one. **⏮ Play all** starts over from the first scene, and *Loop* repeats the whole
folder. Each project's latest save is played and edited, and *Save* and auto-save store every scene
you changed. Each scene has its own undo history, which is dropped once a saved scene is more than
one scene away (only nearby scenes are kept in memory).

**Exporting a whole folder** – press **Export** on the folder. *Video* joins all its scenes into one
video with their audio, in custom order; pick the best quality or a small file for Discord. Scenes
of another canvas size are fitted into the largest one's. *Project file* packs the folder, its
subfolders and every project into one `.fsk` file, and **Import…** brings it back as a folder (its
collages aren't included). With a folder open, the video button in the editor asks whether to export
this scene or the whole folder.

**Drawing**
- Layers: add, delete, reorder, rename (double-click), hide, opacity, duplicate, merge down.
  The layer stack is shared by every frame; each frame has its own drawing on each layer.
- Brush and eraser with size, opacity, smoothing and pen pressure. Brush and eraser keep separate
  sizes, a pen's eraser tip always erases, and painting while a caption layer is active switches
  back to your last drawing layer.
- Spray can (A): rough specks inside the nozzle. Each speck carries the opacity, so paint builds
  up where specks overlap, and holding still keeps spraying. Size, opacity, density and smoothing.
- Every slider has a number box next to it for typing an exact value. Some boxes go past the
  slider's ends: brush size up to 2000, clip gain up to 1000%, track volume up to 400%.
- Color picker, hex entry, palette, recent colors and an eyedropper (Alt+click while painting).
- Fill bucket with its own opacity (repeated fills stack), tolerance, "sample all layers" and 1px
  grow to close line-art gaps.
- Rectangle and lasso selection. Painting and filling stay inside the selection. Drag the square
  handles on a selection's box to resize what's selected (Shift keeps the shape), or the round
  handle above it to rotate it (Shift snaps to 15°). Rot −90 / Rot +90 (Shift+R) turn the selection,
  or the whole layer, by a quarter turn. Further resizes, rotations and moves redraw from the
  original pixels, so it doesn't get blurrier or cut off at the canvas edge.
- Move tool for the selection, or the whole layer when nothing is selected. Copy / cut / paste.
- Ctrl+click or Shift+click layers in the layer list to select several. Ctrl+C then copies them
  merged (inside the selection, if any) and Ctrl+X clears them all in one undo step.
  Ctrl+Shift+C copies the whole visible frame, captions included.
- Flip H / Flip V (Shift+H / Shift+V) mirror the selection in place, or the whole layer when
  nothing is selected. The result stays movable until you press Enter.
- Paste from the system clipboard (Ctrl+V): images from other apps land centered (scaled to fit)
  as a movable selection, audio files are imported, and text becomes a caption. Copy (Ctrl+C) also
  puts the selection on the system clipboard as a PNG. Images and audio can be dropped onto the canvas too.
- Undo / redo, zoom, pan, onion skin and PNG export of the current frame.
- **Copy video** records the whole scene with all audio tracks as an MP4 (H.264 + AAC; WebM if the
  browser can't make MP4) and puts the file on the system clipboard, so Ctrl+V in Discord (or
  Explorer / Finder) uploads it as a video. In Chrome / Edge it is encoded directly (WebCodecs):
  each drawing is encoded once and held for its duration, so it takes seconds, not the scene's
  length. Other browsers fall back to recording in real time (keep the tab open). Click the button
  again to cancel. Shift+click saves the file instead. The bitrate aims to stay under
  Discord's 10 MB limit. Copies are kept in `data/exports/` (the newest 10). Copying a file to the
  clipboard uses PowerShell on Windows, `osascript` on macOS and `xclip` / `wl-copy` on Linux. If
  that fails, the video is downloaded instead. If `ffmpeg` is installed, the file is remuxed so
  players show its length right away.

**Frames & timing** – add, duplicate, delete and reorder frames (drag the thumbnails),
set each frame's time in seconds or apply one time to all, and play back with looping. The **Speed %** box
next to Loop plays the whole scene faster or slower for testing. The audio keeps its pitch
at every speed (it is time-stretched, not sped up). It isn't saved and doesn't affect exports.

**Audio tracks** – any number of tracks (rename by double-clicking, mute, volume). A clip
starts on a frame and keeps playing across the following frames until it ends, until the next
clip on the same track starts, or, with *Stop at frame end*, when its frame ends. Record from the
microphone or *Import audio…* (mp3, wav, ogg, m4a, …, or paste / drop a file) onto the selected
track at the current frame. Drag clips in the track view to move them in time or onto another
track (they snap to frame starts); click the ruler to jump to a frame. On the waveform, drag to
select and *Clip to selection*, *Cut selection*, *Silence*, *Normalize*, adjust gain, or
*Fit frame to clip*. To split a clip, press *Split* (or S) and click the clip in the tracks or on
the waveform where it should be cut; split points snap to frame edges when close (the line turns
yellow), and Esc cancels. Alt+click in the tracks splits right away. If a point is already marked on
the waveform, *Split* cuts there; with a region selected, it cuts at both edges. Each part is then
its own clip you can drag separately. After clicking in the audio panel, Ctrl+C / Ctrl+X copy
or cut the selected clip (or just the selected region) and Ctrl+V pastes it at the current frame;
Delete removes the clip. Saves from older versions turn per-frame audio into a "Voice" track whose
clips stop at their frame's end, so they sound the same.

**Captions** – caption layers are their own layer type. A frame's first caption is centered at
the bottom by default and long text wraps. The quickest way to caption is the **Caption** box in
the frames bar: type, then press Enter to move to the next frame (Shift+Enter goes back). With the
Caption tool (T), click to add a caption, click one to edit its text, font, size, colors, outline,
box, alignment and position (Top / Middle / Bottom / Free, plus margin), and drag to move it.
Dragging it near the top, middle or bottom spot snaps it back. New captions use the last style
you picked. A Free caption shows handles on its box: drag them to resize the box, and the text
re-wraps to the new width and stays centered inside (*Auto size* fits the box to the text again).
*Apply style to all frames* gives every caption on the layer the same look and spot;
*Copy to next frame* carries a caption forward.

**Screentime** – select a project and press **Screentime** (next to Export) to go through its
frames without editing them. In the sidebar, tick the characters in each frame, or press **½** for
someone only partly in it. A frame's dialogue is its captions: press **💬** next to a character to
give them the words that have no speaker yet, then click or drag across words to give a line's words
to different speakers (Shift+💬 gives them every word; right-click clears a word). **Done & next**
(Enter) marks the frame and moves on; **Same cast as previous** (P) copies the last frame's
characters. Number keys 1–9 tick the characters numbered in the list (Shift = partly, Alt = speaker).
The **Stats** tab works everything out as you go: each character's screen time (with % of the
runtime and the time partly in frame), frames, dialogue frames, sentences, words, characters spoken,
speaking time and speed (words per minute), with a pie of who has the screen time (or the words).
You choose whether a frame someone is only partly in counts fully, half or not at all. Speaking
time splits each frame's time between its speakers by how much of the text each one says.
Characters are shared by every project and can be added, renamed, recolored, put in folders,
dragged and deleted. The markings belong to the project (by frame), so every save with the same
frames shares them. If a caption changes later, its speakers carry over where the words match
and the frame is flagged to check again. A folder's **Screentime** button shows how far each of
its projects (subfolders included) has got. Once every project is done, it shows the stats for the
whole folder (each project's latest save) with a column for how many projects each character is in.
Export / Import carry a project's markings and the characters they name.

**Collages** – select a folder and press **+ Collage** (or **+ New collage** in its list) and name
it. **Pick frames** shows every frame of the folder's projects (its scenes, subfolders included),
scene by scene. Tick scenes and characters on the right to narrow them down: frames with *any* of
the ticked characters, or only frames with *all* of them (who is in a frame comes from Screentime).
Click frames to put them in the collage (Shift+click for a run), and press **CC** on a frame to show
or hide its captions. The **Collage** tab lays the chosen frames out together in story order, each
whole at its own shape, some bigger and some smaller so they fit neatly. **Shuffle layout** (S)
tries other good arrangements, **★** on a frame makes it bigger and **✕** takes it out; shape,
spacing, rounded corners and background are on the right. **Copy image** (Ctrl+C) puts it on the
clipboard to paste anywhere, **Save image** (Ctrl+S) downloads a PNG, and **Share…** opens the
share sheet on phones. A folder keeps all its collages, with a small picture of each: open one to
change it, or rename, duplicate or delete it. They follow later edits to the drawings (each
project's latest save). Deleting a folder deletes its collages.

## Shortcuts

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| B / A / E / G / I | Brush / Spray / Eraser / Fill / Eyedropper | Space | Play / stop |
| M / L / V / T | Rect / Lasso / Move / Caption | ← → or , . | Previous / next frame |
| [ / ] | Brush size | R | Record / stop |
| Ctrl+Z / Ctrl+Y | Undo / redo | Ctrl+S | Save |
| Ctrl+A / Ctrl+D | Select all / deselect | Delete | Clear selection or caption |
| Ctrl+C / X / V | Copy / cut / paste (incl. system clipboard) | Enter | Commit a move |
| Ctrl+wheel | Zoom | Middle-drag or H | Pan |
| Shift+H / Shift+V | Flip selection (or layer) horizontally / vertically | S | Split audio clip |
| Shift+R | Rotate selection (or layer) 90° clockwise | PgUp / PgDn | Previous / next scene (whole folder) |

## Storage & git

Projects are saved to `data/projects/<project-id>/` as `project.json` plus one
JSON file per save (drawings embedded as PNG, audio as WAV), plus `screentime.json` for its
Screentime markings. Folders and the custom order are in `data/library.json`, and Screentime's
characters in `data/characters.json`. Every folder's collages are in `data/collages.json`. `data/` is in
`.gitignore` so the repository tracks only the app; remove that line if you
want to commit your artwork too (Git LFS is a good fit for large saves).

## Layout

```
server.py        Python HTTP server + JSON API for projects/saves
app/index.html   UI markup
app/styles.css   Styles
app/js/main.js   Project manager (home screen)
app/js/library.js Folders, custom order and sorting for the home screen
app/js/screentime.js Screentime: who is in each frame and who says what, stats, folder totals
app/js/screenstats.js Screentime's counting (no page code)
app/js/characters.js Screentime's character list (shared by all projects, with folders)
app/js/collage.js Collages: picking a folder's frames, the collage screen, the stored list
app/js/collagelayout.js Collage layouts (no page code)
app/js/folder.js Playing, editing and exporting a whole folder as one run of scenes
app/js/editor.js Drawing, layers, frames, captions, playback
app/js/audio.js  Mic recording, audio import, WAV encode/decode, playback, waveform editor
app/js/tracks.js Multi-track audio view
app/js/api.js    API client
app/js/util.js   DOM helpers, modals, toasts, slider + number box pairing
app/privacy.html, app/terms.html, app/legal.css   Privacy policy and terms of service
404.html         Not-found page (GitHub Pages serves it for missing paths; server.py does too)
```
