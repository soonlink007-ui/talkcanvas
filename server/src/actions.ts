import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, isNotNull, isNull, like, lt, ne } from "drizzle-orm";
import * as schema from "./schema";
import { buildBlockWorldScene } from "./blockScene";
import {
  buildPrimitiveMesh, compactShapeSchema, expandPixelArt, expandSketchShapes,
  expandVoxels, pixelDocument, pixelPaletteSchema, pixelRowsSchema,
  primitiveSchema, voxelFillSchema, voxelLayerSchema, voxelPaletteSchema,
  voxelTupleSchema, type CompactVoxel,
} from "./compact";

// The editable document format, handed to Muse alongside every drawing so the
// agent can render, understand, and write back the same shape of data.
const FORMAT =
  "document is JSON. Sketch: {\"kind\":\"sketch\",\"width\":900,\"height\":1500,\"originX\":0,\"originY\":0,\"layers\":[...],\"currentLayer\":\"layer id\",\"shapes\":[...],\"background\":null}. Default canvas 900×1500; Expand all around adds +225 per side, maximum 2700×3300, only increasing width/height and moving originX/originY outward. Existing stroke, text and Background coordinates stay unchanged, so new areas may have negative coordinates. Current paper is x originX..originX+width, y originY..originY+height. " +
  "layers run bottom to top (at most 12), each {\"id\":\"...\",\"name\":\"Layer 1\",\"visible\":true,\"opacity\":0.1 to 1,\"shapes\":[...],\"image\":null or {\"drawingId\":123,\"x\":0,\"y\":0,\"width\":900,\"height\":1500}}; currentLayer is the selected layer id, and brush, shapes, text, eraser, Grab and clear act only on it. " +
  "image is the original AI Image/photo work id referenced by a Background layer and its original x/y/width/height rectangle: render the original proportionally into that rectangle, then draw layer shapes in order; expanding paper only adds paper around it, never stretches or recentres Background. Eraser cuts only its own layer (it can erase visible Background, but the original file is unchanged); visible:false layers are hidden with data intact. " +
  "In each layer, shape t is pen/eraser (pts is [{x,y}]), line/rect/ellipse/arrow (a and b endpoints; rect/ellipse may have fill:true), " +
  "curve (a start, c control, b end, quadratic Bezier), text (at position, text, size), cut (pts closed selection, cutting only this layer inside it, no color/w); other items have color (#rrggbb) and w (line width, except text), and board-drawn items also have seq (cross-layer stroke order used by Undo; preserve it). " +
  "Sketch Grab is Photoshop-style current-layer box/lasso: the orange dashed line is only this device selection and never enters document; after selecting, separately choose grab as layer, move, delete or recolour. The transparent PNG is an independent image work inserted as an image layer directly above the source (rectangle is the selection bounds or moved bounds); move/recolour also append cut to the source, delete only appends cut, original files and other layers stay put, and actions undo and synchronise across devices. For a complex spoken Grab, Muse must call getDeviceControl then getLatestDrawing to fresh-read the current Sketch document and thumbnail, identify layer and coordinates from the description, and ask rather than guess if unclear; for imported/photo image layers use getCurrentPhoto({id:image.drawingId,includeImage:true}) for original bytes (AI images use getDrawing imageUrl), locally render/crop a transparent PNG from the layer rectangle and shapes, save it with uploadPhoto (openInPhoto:false; imageBase64 may be $file), then savePolishedDrawing a version preserving size and all layers: grab only inserts a layer, move/recolour cuts source and inserts, delete only cuts. Never flatten layers or draw the dashed selection into document. " +
  "Sketch Import sits beside Export: PNG, JPG/JPEG/JFIF, WebP, GIF (first frame), BMP, SVG, AVIF and ICO decode directly; HEIC/HEIF/TIFF depend on this browser, convert to JPEG/PNG as an image work in the bottom Background layer while the drawing layer stays selected. PDF/PPTX cannot become layers directly and must first be exported or screenshot as PNG/JPG. " +
  "Top-level shapes is only a compatibility copy of visible layer shapes bottom to top and background only the first Background; layers win conflicts, so never change only top-level shapes. " +
  "Muse write-backs must preserve width/height/originX/originY, layer ids, order, names, visibility, opacity, image including rectangle, and currentLayer unless the user explicitly asks to expand or move; the server fills omitted size from the original and an expanded canvas must never shrink to default. Unrequested layers stay unchanged; change only the specified layer (or currentLayer), add/delete/reorder/opacity only at user intent, and keep top-level shapes/background consistent with layers (server synchronises again). " +
  "Old sketches without layers: background:{drawingId,opacity,visible} is the bottom Background layer and shapes is Layer 1 above it; opening migrates this way with nothing lost. curvePts are unfinished curve points. " +
  "Pixel 2D: {\"kind\":\"pixel\",\"size\":32,\"cells\":[...],\"frames\":[...],\"frameIndex\":0,\"layerIndex\":0}. Default 32×32 cells, plus 16×16 and 64×64 presets; Expand all around adds +8 cells per side, maximum 192×192, so size may be an integer 16..192. Expansion keeps every frame and layer cell-for-cell in the middle with transparent new areas. " +
  "cells is the current frame composite of visible layers, length size*size, row-major, each \"#rrggbb\" or null (transparent); " +
  "each frame has layers (bottom to top, each id, name, visible, cells), and layerIndex is current. Preserve current size, frame/layer structure and ids unless expansion or a preset is explicitly requested; change only specified frame/layer (or current), and keep top-level cells equal to the current composite. Old Pixel 2D without frames uses cells only. For a whole new pixel picture do not write cells cell by cell; use savePixelArtCompact to send palette+rows (one character string per row) in one call and the server expands it. A whole Sketch uses saveSketchCompact (compact shapes such as path strings), a whole block scene saveVoxelSceneCompact (fills ranges / layers character maps), and a parametric smooth model saveModelCompact (primitives parts) — never write the document point by point, block by block or mesh number by mesh number. " +
  "Every action (each stroke, clear current layer, Undo/Redo, layer selection/visibility/add/delete/reorder/rename/opacity, pixel frames, 3D edits, mode and tool settings) synchronises to the server, including empty canvases (Sketch is truly empty only when all layers are empty and no Background). document is always latest, imageUrl thumbnail follows, and document wins conflicts. " +
  "Pixel 3D/3D are two tabs on one scene: {\"kind\":\"three\",\"space\":{\"width\":32,\"depth\":32,\"height\":32},\"voxels\":[{\"x\":0,\"y\":0,\"z\":0,\"color\":\"#rrggbb\",\"block\":\"grass|dirt|stone|log|planks|leaves|sand|brick|glass|snow|gold|diamond (optional; omitted means solid colour)\"}]," +
  '"objects":[{"id":"...","type":"box|sphere|cylinder","x":0,"y":0.5,"z":0,"scale":1,"color":"#rrggbb"}],"lines":[{"id":"...","color":"#rrggbb","height":1,"points":[{"x":0,"z":0}]}],' +
  "\"view\":\"voxel|smooth|model\",\"model\":null or {\"kind\":\"earphone|mesh\",\"name\":\"...\",\"mesh\":{\"positions\":[...],\"indices\":[...],\"colors\":[\"#rrggbb\"]},\"x\":0,\"y\":0,\"z\":0,\"scale\":1,\"rotY\":0,\"tilt\":false,\"color\":\"#rrggbb\"},\"smooth\":null or the same mesh shape,\"syncViews\":true,\"syncPending\":null,\"voxelsFromModel\":false}; " +
  "mesh colors are either omitted as a whole or correspond one-to-one with vertices (length = positions length/3). When assembling parts, give every part its full colour count; a few missing colours shift later parts and the server rejects it. " +
  "space is the shared scene size (width length × depth width × height), default 32×32×32 cells; Expand floor adds +8 cells all around and Add height +16, maximum 128×128×128, changing only space while voxels/model/objects/lines coordinates stay put. Blocks use x -width/2..width/2-1, z -depth/2..depth/2-1, y 0..height-1 upward, 1 cell = 1 block, at most 6000 voxels. Muse must preserve space unless expansion is explicitly requested; the server fills omissions. Select separates selection and action: Pixel 3D single/multi-select blocks (multi tap toggles or box selects many), 3D single/multi-select objects, highlights local only; then separately recolour, delete or move, holding a selected item to move the whole shape. Only the action writes document, undoes and synchronises. view=voxel is Pixel 3D blocks, smooth is blocks smoothed into a realistic object, model is the original smooth model. " +
  "Link switch syncViews (missing/old=true, on by default, user toggles in the bottom toolbar; preserve exactly and never change it yourself): when true both sides synchronise. If Muse changes voxels, smooth must follow (recompute it, or keep old smooth with syncPending:\"smooth\" so the board recomputes from latest blocks in 3D; never leave mismatched smooth looking current without pending). If model/smooth shape changes, update voxels to corresponding blocks (model changes may set syncPending:\"voxels\", but the board revoxelises only when voxelsFromModel=true or voxels are empty); objects/lines show on both sides when linked. When false sides are independent: change only the side named, preserve the other voxels/smooth/model without recomputing or clearing, and objects/lines belong only to 3D. syncPending is \"smooth\"|\"voxels\"|null, naming which side the last change made stale (smooth pending means voxels win; voxels pending means model wins). voxelsFromModel=true means blocks came from model voxelisation; otherwise linking must never overwrite hand-built blocks with model. " +
  "model.kind=earphone is the built-in HAVIT i39 earphone holder v20 one-ribbon version (not final, source ~/workspace/your_files/havit-i39-holder/havit-i39-holder-v20-one-ribbon.stl, millimetres with Z up; in scene 1 cell=10mm, Y up, centred on floor); " +
  "when the user asks in chat to change the holder shape, Muse changes the prior parametric model into a new STL, converts positions+indices to scene coordinates (Y up, 1 cell=10mm, centred, lowest y=0), and writes model.kind=mesh with a clear version name, or changes only voxels as requested. Never pretend the built-in model itself changed. " +
  "All four areas have Clear and reset to default: after two-step confirmation old content is not immediately deleted. keepInTempBeforeReset first puts the current non-empty drawing/scene whole into the Temporary folder in Assets (title, layers/frames/scene, tags, favourite and undo history follow; retention starts then, automatically deleted after 7 days by default if not moved, other folder retention or permanent custom default applies, favourites exempt; failure means no clear). Only after saving does a blank new work clear everything in one tap (all Sketch layers/Background/strokes, all Pixel 2D frames/layers, or the shared Pixel 3D/3D blocks/smooth/original model/objects/lines; other Assets work stays put), sized from that device canvas area then: Sketch actual canvas pixels including density, capped 2700×3300 and possibly landscape, origin 0,0 and one Layer 1; Pixel 2D 16..96 cells from the short side, one frame/layer; 3D equal length/width/height 32..64 cells. Empty first use resets the same way. The blank is an ordinary content change: autosaved, synchronised and undoable, while independent recovery is the old Temporary folder work and new drawing never overwrites it. A size neither factory default nor expansion is not an error and must never shrink to default; preserve it. " +
  "The Temporary folder is the trash: deleting whole content in any area (photo, recording/audio, live frame, or any Sketch/pixel/3D/AI Image/video work in Assets) never destroys it immediately. It goes whole into the system Temporary folder in Assets, marked deleted (trashed_at), and disappears from its area list. Default retention is 7 days from deletion; daily cleanup really deletes only if not restored or moved out (actual changed period applies, and originals still in Sketch Background layers are not automatically deleted yet). For example, if a deleted photo proves better than later shots, reopen it in the Temporary folder; opening, moving to another folder or favouriting restores it, and custom folders are permanent by default. Chat deletion also uses deleteDrawing/deleteMany (trash), restoration restoreDrawings or direct opening; deleteForever only when the user explicitly says delete forever and only for trash. Beside the Assets Temporary folder retention button is Clear Temporary folder contents. Full clear and selective permanent deletion first call previewEmptyTempFolder (ids for selective) with count and size, then emptyTempFolder only after user confirmation. Manage Temporary folder contents ticked items can only go by area to the right folders or be selectively permanently deleted, with no custom-folder choice there; move to custom folders afterwards. Deleted, ordinary and favourite items count; open/in-use/processing items and originals referenced by kept work or undo remain, other folders stay put, and Muse must never skip preview confirmation. Canvas eraser and deleting selections/layers/blocks are edits recovered by Undo, not trash; rolling live frames and video version replacement are automatic rotation, not user deletion. " +
  "Assets has nine system default folders matching content tabs (kind=default, kept permanently, not automatically deleted, cannot be renamed or deleted, subfolders allowed): Sketch, Pixel 2D, 3D, Pixel 3D, AI Image, Photos, Video, Audio and Live Video; areas sketch/pixel/three/pixel3d/image/photo/video/audio/liveframe. New and deleted content still starts in the Temporary folder and existing work never moves itself. Put in the right folder for ticked Manage Temporary folder contents, or moveDrawingsToDefaultFolders when Muse is explicitly asked to file items, moves each by current area to its default folder (3D scene by whether smooth 3D or Pixel 3D is shown); deleted items moving out are restored. That button does not choose custom folders; afterwards use moveDrawings from the right folder. Audio also has a Voice subfolder for voice packs: one file (document kind=voicepack, audio type in Assets and labelled Voice pack), extracted in seconds from a selected own/family speaking sound with speaker consent straight into this permanent subfolder (processed reference, measured pitch features and consent sealed inside), usable after the original is deleted. Speak text by choosing a pack directly (getAudioState voice_packs/selected_voice_pack_id, selectVoicePack, requestVoicePackSpeech), never extracting from audio each time. A pack in the Temporary folder returns to Audio/Voice with Put in the right folder. Making it takes seconds; cloud synthesis is slow, especially first tool installation. Never pitch-shift generic speech to impersonate the pack voice or anyone else. " +
  "Export happens in the board: STL/3MF printing (adjustable longest side in millimetres), GLB/OBJ games (1 cell=1 metre). " +
  "AI image: {\"kind\":\"image\",\"ai\":true,\"prompt\":\"...\",\"style\":\"...\",\"size\":\"...\"}, image in imageUrl. Every generation history item keeps generated content with its prompt then. Choosing history needs no popup: current prompt/style/size/image first automatically become an AI history item in the Temporary folder (including ungenerated edits, without duplicating an identical temporary item), then switch directly; it can be chosen back within 7 days by default. AI Image and Sketch have a one-way link switch (board_state.ai_link; photo link also off by default, Sketch linking is either Photos or AI Image, turning one on automatically turns the other off with UI explanation; getAiState/heartbeat ai_link, setAiLink toggles it). Because there is a prompt, content only flows AI Image to Sketch and Sketch never changes AI image/prompt/history. The AI switch chooses a layer (board_state.ai_link_layer_id, null=Background at very bottom, setAiLinkLayer; an existing layer means only that layer changes, all others including Background stay put, tracing makes it translucent). Linking needs no confirmation or popup and replaces only the selected layer; if it had content, only that layer old content goes separately to the Temporary folder for 7 days by default, never the whole sketch, and Undo in the original returns to before linking. An AI image can therefore sit above Background. " +
  "video: {\"kind\":\"video\",\"prompt\":\"action prompt\",\"status\":\"pending|done|failed\"}, generated from the current drawing and played in Assets. " +
  'photo: {"kind":"photo","width":0,"height":0,"originalName":"...","originalFormat":"JPG","storedFormat":"JPEG","editLog":["Rotate 90°"],"sunnyRequest":"...","sunnyStatus":"idle|pending|failed"}; ' +
  "Photos and Sketch have a visible link switch (board_state.photo_link, only in Photos and never Sketch; AI link also off by default and either/or; getPhotoState/heartbeat photo_link, setPhotoLink toggles it). When off, taking, uploading, opening or editing photos never changes Sketch: Background once pointed directly at a photo id and in-place edits changed Sketch (often only visible on reopening due to cache), but now the server first replaces sketches using it with a frozen copy. The Photos switch chooses a layer (board_state.photo_link_layer_id, null=Background at very bottom, setPhotoLinkLayer; existing layer only, all others including Background stay put, tracing translucent). When on, current photo goes to the selected layer (photoLink:true; preserve marker and layer in Sketch write-backs), as do new, uploaded, opened, live-frame and Muse-edited versions. No confirmation or popup, including background edits: only selected layer changes. Editing the same photo already there updates that layer while strokes stay put, without history or a popup per stroke. Photos does not duplicate line/text tools: lines, shapes, text and eraser are in Sketch, strokes stay in Sketch layers and never write back to the photo; Photos keeps crop, rotate, flip, mosaic, local blur and colour. When a new photo replaces selected-layer content, only that layer old content goes separately to the Temporary folder in Assets (title with layer name and before linking, photo frozen, 7 days by default from then), never the whole sketch; other layers including Background remain, Undo returns, and moving/favouriting keeps it. Muse must not bypass the switch: when off, change only the side named. " +
  "The current photo image itself is authoritative (manual edits baked in and autosaved live). Muse uses getCurrentPhoto(includeImage:true) for current image and edit state, then saveMusePhoto for a new version. With a photo, it is at the top of Photos and its prompt box is below (document.sunnyRequest; getCurrentPhoto also returns prompt): typing autosaves, and when asked in chat to insert or revise a sentence Muse uses setPhotoPrompt for the same box (text only, no image edit), visible and editable within seconds. To actually edit from it, read the image and write back with saveMusePhoto, or the user taps Ask Muse to edit from this.";

type Row = typeof schema.drawings.$inferSelect;
type Mode = "sketch" | "pixel" | "three";

/** A missing thumbnail/file blob must never take the whole board down:
 *  the document is the work, the picture beside it is replaceable, so a
 *  key the blob store no longer has reads as no image, not a 500. */
async function blobUrl(ctx: Ctx, key: string): Promise<string | null> {
  try {
    return await ctx.blobs.getUrl(key);
  } catch {
    return null;
  }
}

function modeOf(document: string): string {
  try {
    const kind = (JSON.parse(document) as { kind?: unknown }).kind;
    return typeof kind === "string" ? kind : "sketch";
  } catch {
    return "sketch";
  }
}

const isIntIn = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** The scene's shared room. Old scenes have no space and are the default
 *  32×32×32; a present-but-invalid space is refused rather than guessed. */
function spaceOf(input: unknown): { width: number; depth: number; height: number } | null {
  if (input === undefined || input === null) return { width: 32, depth: 32, height: 32 };
  if (!input || typeof input !== "object") return null;
  const s = input as { width?: unknown; depth?: unknown; height?: unknown };
  if (!isIntIn(s.width, 32, 128) || s.width % 2 || !isIntIn(s.depth, 32, 128) || s.depth % 2 || !isIntIn(s.height, 32, 128)) return null;
  return { width: s.width, depth: s.depth, height: s.height };
}

function sizeOf(document: string): string {
  try {
    const doc = JSON.parse(document) as { kind?: string; size?: number; width?: number; height?: number; space?: unknown; voxels?: unknown[]; objects?: unknown[] };
    if (doc.kind === "pixel" && doc.size) return `${doc.size}×${doc.size} pixels`;
    if (doc.kind === "three") {
      const model = (doc as { model?: { name?: string } | null }).model;
      const space = spaceOf(doc.space) ?? { width: 32, depth: 32, height: 32 };
      return `space ${space.width}×${space.depth}×${space.height} cells · ${Array.isArray(doc.voxels) ? doc.voxels.length : 0} blocks${model?.name ? ` · ${model.name}` : ` · ${Array.isArray(doc.objects) ? doc.objects.length : 0} objects`}`;
    }
    if (doc.kind === "voicepack") return "Voice pack";
    if (doc.width && doc.height) return `${doc.width}×${doc.height}`;
    return "";
  } catch {
    return "";
  }
}

function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/^data:[^,]+,/, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Anything put back on the board must really open there, so check it can. */
function checkEditableDocument(document: string, expectedKind: string) {
  let doc: { kind?: unknown; width?: unknown; height?: unknown; originX?: unknown; originY?: unknown; shapes?: unknown; layers?: unknown; currentLayer?: unknown; size?: unknown; cells?: unknown; frames?: unknown; space?: unknown; voxels?: unknown; objects?: unknown; lines?: unknown };
  try {
    doc = JSON.parse(document) as typeof doc;
  } catch {
    throw new Error("document is not valid JSON");
  }
  if (doc.kind !== expectedKind) {
    throw new Error(`document kind must be ${expectedKind} , the same kind as the original so the board can show it directly`);
  }
  if (expectedKind === "sketch") {
    if (!Array.isArray(doc.shapes)) throw new Error("Sketch document is missing its shapes array");
    // Omitted bounds are an old drawing (or a write-back the server fills
    // from its source); present bounds must be a room the board can open.
    if (
      (doc.width !== undefined && !isIntIn(doc.width, 300, 2700))
      || (doc.height !== undefined && !isIntIn(doc.height, 300, 3300))
      || (doc.originX !== undefined && !isIntIn(doc.originX, -2000, 2000))
      || (doc.originY !== undefined && !isIntIn(doc.originY, -2000, 2000))
    ) {
      throw new Error("Sketch width/height/originX/originY must be integers: default 900×1500, origin 0,0, expanded maximum 2700×3300, original coordinates unchanged");
    }
    if (doc.layers !== undefined) {
      if (!Array.isArray(doc.layers) || !doc.layers.length || doc.layers.length > 12) {
        throw new Error("Sketch layers must be an array of 1 to 12 layers, bottom to top");
      }
      const ids = doc.layers.map((l) => (l && typeof l === "object" ? (l as { id?: unknown }).id : null));
      if (
        doc.layers.some((l) => !l || typeof l !== "object" || !Array.isArray((l as { shapes?: unknown }).shapes))
        || ids.some((id) => typeof id !== "string" || !id)
        || new Set(ids).size !== ids.length
      ) {
        throw new Error("Every Sketch layer needs a unique id and shapes array");
      }
      if (typeof doc.currentLayer !== "string" || !ids.includes(doc.currentLayer)) {
        throw new Error("Sketch currentLayer must be the id of one layer");
      }
      for (const layer of doc.layers) {
        const image = (layer as { image?: unknown }).image;
        if (!image || typeof image !== "object") continue;
        const r = image as { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
        if (
          (r.x !== undefined && !isIntIn(r.x, -2000, 4000))
          || (r.y !== undefined && !isIntIn(r.y, -2000, 4000))
          || (r.width !== undefined && !isIntIn(r.width, 1, 2700))
          || (r.height !== undefined && !isIntIn(r.height, 1, 3300))
        ) throw new Error("Sketch background image x/y/width/height must be its original integer rectangle; expanding paper must not stretch or move it");
      }
    }
  }
  if (expectedKind === "pixel") {
    const size = typeof doc.size === "number" ? doc.size : 0;
    if (!isIntIn(size, 16, 192) || !Array.isArray(doc.cells) || doc.cells.length !== size * size) {
      throw new Error("Pixel drawing document size must be an integer from 16 to 192 (default 32, larger after expansion), and cells length must be size*size");
    }
    if (doc.frames !== undefined) {
      const badFrame = !Array.isArray(doc.frames) || doc.frames.some((f) => {
        const layers = f && typeof f === "object" ? (f as { layers?: unknown }).layers : null;
        return !Array.isArray(layers) || layers.some((l) => {
          const cells = l && typeof l === "object" ? (l as { cells?: unknown }).cells : null;
          return !Array.isArray(cells) || cells.length !== size * size;
        });
      });
      if (badFrame) throw new Error("Every pixel frame and layer cells length must be size*size; expansion adds cells outward to all frames and layers");
    }
  }
  if (expectedKind === "three") {
    if (!Array.isArray(doc.voxels) || !Array.isArray(doc.objects) || !Array.isArray(doc.lines)) {
      throw new Error("3D document needs voxels, objects and lines arrays");
    }
    if (doc.voxels.length > 6000 || doc.objects.length > 40 || doc.lines.length > 40) {
      throw new Error("Pixel 3D allows at most 6000 blocks, 40 objects and 40 lines so phones stay responsive");
    }
    const space = spaceOf(doc.space);
    if (!space) {
      throw new Error("3D space must be {width,depth,height}: default 32×32×32, width/depth even 32..128, height 32..128; Expand floor/Add height changes only space");
    }
    const occupied = new Set<string>();
    for (const raw of doc.voxels) {
      const v = raw && typeof raw === "object" ? raw as { x?: unknown; y?: unknown; z?: unknown } : {};
      if (!isIntIn(v.x, -space.width / 2, space.width / 2 - 1) || !isIntIn(v.y, 0, space.height - 1) || !isIntIn(v.z, -space.depth / 2, space.depth / 2 - 1)) {
        throw new Error(`3D block coordinates are outside the current space ${space.width}×${space.depth}×${space.height} cells; expand floor or add height first rather than clamping blocks to the edge`);
      }
      const key = `${v.x},${v.y},${v.z}`;
      if (occupied.has(key)) throw new Error(`3D cell ${key} has two blocks; one cell holds one block`);
      occupied.add(key);
    }
    const meshes = [
      (doc as { smooth?: { positions?: unknown; indices?: unknown; colors?: unknown } | null }).smooth,
      (doc as { model?: { mesh?: { positions?: unknown; indices?: unknown; colors?: unknown } } | null }).model?.mesh,
    ];
    if (meshes.some((m) => m && (!Array.isArray(m.positions) || !Array.isArray(m.indices) || m.positions.length > 180_000 || m.indices.length > 240_000))) {
      throw new Error("3D model is too detailed; simplify it to at most 80,000 triangles");
    }
    // One colour per vertex, exactly: a part given a few colours too few
    // shifts every later part's colours forward (the duck's beak ended up
    // wearing the eyes' black). Refuse it here so the writer fixes the
    // counts instead of the board guessing. The board itself always saves
    // a normalised, full-length list, so autosave is unaffected.
    for (const m of meshes) {
      if (m && Array.isArray(m.positions) && m.colors !== undefined) {
        const vertices = Math.floor(m.positions.length / 3);
        if (!Array.isArray(m.colors) || m.colors.length !== vertices) {
          throw new Error(`3D model colors must correspond one-to-one with vertices: ${vertices} vertices need ${vertices} colours (now ${Array.isArray(m.colors) ? m.colors.length : "not an array"}); missing colours shift later parts, so omit the whole array if colour is not wanted`);
        }
      }
    }
  }
}

/** A cleared board is a real state: its old thumbnail must not survive it. */
function isEmptyDocument(document: string): boolean {
  try {
    const doc = JSON.parse(document) as {
      kind?: string; shapes?: unknown[]; background?: unknown; curvePts?: unknown[];
      layers?: { shapes?: unknown[]; image?: unknown }[];
      cells?: (string | null)[]; frames?: { layers: { cells: (string | null)[] }[] }[];
      voxels?: unknown[]; objects?: unknown[]; lines?: unknown[]; model?: unknown; smooth?: unknown;
    };
    if (doc.kind === "sketch") {
      if (doc.layers?.length) return doc.layers.every((l) => !l.shapes?.length && !l.image) && !doc.curvePts?.length;
      return !doc.shapes?.length && !doc.background && !doc.curvePts?.length;
    }
    if (doc.kind === "pixel") {
      return doc.frames?.length
        ? doc.frames.every((f) => f.layers.every((l) => l.cells.every((c) => !c)))
        : (doc.cells ?? []).every((c) => !c);
    }
    if (doc.kind === "three") return !doc.voxels?.length && !doc.objects?.length && !doc.lines?.length && !doc.model && !doc.smooth;
    return false;
  } catch {
    return false;
  }
}

async function drawingById(ctx: Ctx, id: number | null | undefined): Promise<Row | null> {
  if (id == null) return null;
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.drawings).where(eq(schema.drawings.id, id)).limit(1);
  return row ?? null;
}

/** Assets type: one 3D scene counts as Pixel 3D or 3D by what it is showing. */
function assetTypeOf(document: string): string {
  try {
    const doc = JSON.parse(document) as { kind?: string; view?: string };
    if (doc.kind === "three") return doc.view === "smooth" || doc.view === "model" ? "three" : "pixel3d";
    // A Voice pack belongs to Audio: same type filter, same default folder.
    if (doc.kind === "voicepack") return "audio";
    return typeof doc.kind === "string" ? doc.kind : "sketch";
  } catch {
    return "sketch";
  }
}

function cleanTags(tags: string[]): string[] {
  const out: string[] = [];
  tags.forEach((t) => {
    const tag = t.trim().slice(0, 16);
    if (tag && !out.includes(tag) && out.length < 12) out.push(tag);
  });
  return out;
}

function tagsOf(row: Row): string[] {
  try {
    const tags = JSON.parse(row.tags) as unknown;
    return Array.isArray(tags) ? cleanTags(tags.filter((t): t is string => typeof t === "string")) : [];
  } catch {
    return [];
  }
}

type FolderRow = typeof schema.folders.$inferSelect;

async function allFolders(ctx: Ctx): Promise<FolderRow[]> {
  return ctx.db<typeof schema>().select().from(schema.folders).orderBy(schema.folders.createdAt, schema.folders.id);
}

/** The system Temporary folder: always there, always visible, 7 days by default.
 *  Every folder the user makes starts permanent. */
async function ensureTempFolder(ctx: Ctx): Promise<FolderRow> {
  const db = ctx.db<typeof schema>();
  const [existing] = await db.select().from(schema.folders).where(eq(schema.folders.kind, "temp")).limit(1);
  if (existing) return existing;
  const now = new Date();
  const [inserted] = await db
    .insert(schema.folders)
    .values({ name: "Temporary folder", parentId: null, kind: "temp", retentionDays: 7, createdAt: now, updatedAt: now })
    .returning();
  if (!inserted) throw new Error("Temporary folder could not be created");
  return inserted;
}

/** One system default folder per content tab, in tab order. `area` is the
 *  Assets asset type, so a 3D scene belongs to 3D or Pixel 3D by what it is
 *  showing when the user files it. New and deleted work still starts in
 *  the Temporary folder; these are the permanent homes it can be filed into. */
const DEFAULT_FOLDERS = [
  { area: "sketch", name: "Sketch" },
  { area: "pixel", name: "Pixel 2D" },
  { area: "three", name: "3D" },
  { area: "pixel3d", name: "Pixel 3D" },
  { area: "image", name: "AI Image" },
  { area: "photo", name: "Photos" },
  { area: "video", name: "Video" },
  { area: "audio", name: "Audio" },
  { area: "liveframe", name: "Live Video" },
] as const;

async function ensureDefaultFolders(ctx: Ctx): Promise<FolderRow[]> {
  const db = ctx.db<typeof schema>();
  const existing = await allFolders(ctx);
  for (const wanted of DEFAULT_FOLDERS) {
    const row = existing.find((f) => f.area === wanted.area);
    if (row) {
      if (row.kind !== "default" || row.name !== wanted.name || row.parentId !== null || row.retentionDays !== 0) {
        await db.update(schema.folders)
          .set({ kind: "default", name: wanted.name, parentId: null, retentionDays: 0, updatedAt: new Date() })
          .where(eq(schema.folders.id, row.id));
      }
      continue;
    }
    const now = new Date();
    try {
      await db.insert(schema.folders).values({
        name: wanted.name, parentId: null, kind: "default", area: wanted.area,
        retentionDays: 0, createdAt: now, updatedAt: now,
      });
    } catch {
      // Another screen may have created it first; the unique area index
      // kept exactly one, and the fresh read below finds it.
    }
  }
  const fresh = await allFolders(ctx);
  // A Voice subfolder under Audio holds voice packs: a pack is one file in
  // Assets like any other work, made straight into this permanent
  // subfolder instead of the Temporary folder, so voices never sit under a
  // 7-day clock among the recordings. Repaired here if it is missing.
  const audioFolder = fresh.find((f) => f.area === "audio");
  if (audioFolder && !fresh.some((f) => f.parentId === audioFolder.id && f.name === "Voice")) {
    const now = new Date();
    await db.insert(schema.folders).values({
      name: "Voice", parentId: audioFolder.id, kind: "project", area: null,
      retentionDays: 0, createdAt: now, updatedAt: now,
    }).catch(() => undefined);
  }
  return DEFAULT_FOLDERS.flatMap((wanted) => {
    const row = fresh.find((f) => f.area === wanted.area);
    return row ? [row] : [];
  });
}

/** The Voice subfolder under the Audio default folder, where Voice pack files
 *  live. Falls back to the Audio folder itself rather than losing a pack. */
async function ensureVoicePackFolder(ctx: Ctx): Promise<FolderRow> {
  const defaults = await ensureDefaultFolders(ctx);
  const audioFolder = defaults.find((f) => f.area === "audio");
  if (!audioFolder) throw new Error("Audio folder was not found. Try again.");
  const folders = await allFolders(ctx);
  return folders.find((f) => f.parentId === audioFolder.id && f.name === "Voice") ?? audioFolder;
}

async function folderById(ctx: Ctx, id: number | null | undefined): Promise<FolderRow | null> {
  if (id == null) return null;
  const [row] = await ctx.db<typeof schema>().select().from(schema.folders).where(eq(schema.folders.id, id)).limit(1);
  return row ?? null;
}

/** New work starts in the Temporary folder; a new version of existing work stays
 *  in that work's folder with its tags, so a project never leaks into temp. */
async function placeForNewWork(ctx: Ctx, source?: Row | null): Promise<{ folderId: number | null; tags: string }> {
  if (source) return { folderId: source.folderId, tags: source.tags };
  return { folderId: (await ensureTempFolder(ctx)).id, tags: "[]" };
}

/** Keep a sketch write-back's compatibility copies honest from its layers. */
function syncSketchCompat(doc: Record<string, unknown>) {
  if (!Array.isArray(doc.layers) || !doc.layers.length) return;
  const layers = doc.layers as Record<string, unknown>[];
  doc.shapes = layers
    .filter((l) => l.visible !== false)
    .flatMap((l) => (Array.isArray(l.shapes) ? l.shapes : []));
  const imageLayer = layers.find((l) => l.image && typeof l.image === "object");
  const image = imageLayer?.image as { drawingId?: unknown } | undefined;
  doc.background = typeof image?.drawingId === "number"
    ? {
        drawingId: image.drawingId,
        opacity: typeof imageLayer?.opacity === "number" ? imageLayer.opacity : 1,
        visible: imageLayer?.visible !== false,
      }
    : null;
}

async function boardRow(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.boardState).where(eq(schema.boardState.id, 1)).limit(1);
  return row ?? null;
}

/** board_state.settings is shared by several areas (tools, camera, the
 *  audio generation schemes…), so a save merges its own keys over what is
 *  stored instead of replacing the whole JSON and dropping the rest. */
function mergedSettings(existing: string, patch: Record<string, unknown>): string {
  let cur: Record<string, unknown> = {};
  try { const v = JSON.parse(existing || "{}") as unknown; if (v && typeof v === "object" && !Array.isArray(v)) cur = v as Record<string, unknown>; } catch { /* start clean */ }
  return JSON.stringify({ ...cur, ...patch });
}

async function ensureBoard(ctx: Ctx, activeMode: Mode = "sketch") {
  const existing = await boardRow(ctx);
  if (existing) return existing;
  const db = ctx.db<typeof schema>();
  const now = new Date();
  await db.insert(schema.boardState).values({ id: 1, activeMode, updatedAt: now });
  const created = await boardRow(ctx);
  if (!created) throw new Error("Board state could not be saved");
  return created;
}

async function patchBoard(
  ctx: Ctx,
  patch: Partial<{
    activeMode: Mode;
    sketchId: number | null;
    pixelId: number | null;
    threeId: number | null;
    pendingSourceId: number | null;
    pendingSince: Date | null;
    aiPrompt: string;
    aiStyle: string;
    aiSize: string;
    aiImageId: number | null;
    settings: string;
    videoPrompt: string;
    videoSourceKind: string;
    videoSourceId: number | null;
    retentionDays: number;
    photoId: number | null;
    photoLink: boolean;
    aiLink: boolean;
    pendingPhotoLink: string | null;
    photoLinkLayerId: string | null;
    aiLinkLayerId: string | null;
    audioId: number | null;
    controlDeviceId: string | null;
    voiceDeviceId: string | null;
    voiceDeviceAt: Date | null;
  }>,
  activeModeIfNew: Mode = "sketch",
) {
  await ensureBoard(ctx, activeModeIfNew);
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.boardState)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(schema.boardState.id, 1));
}

async function rememberOpen(ctx: Ctx, mode: Mode, id: number, makeActive: boolean) {
  await patchBoard(
    ctx,
    {
      ...(mode === "sketch" ? { sketchId: id } : mode === "pixel" ? { pixelId: id } : { threeId: id }),
      ...(makeActive ? { activeMode: mode } : {}),
    },
    mode,
  );
}

async function fullDrawing(ctx: Ctx, row: Row) {
  return {
    id: row.id,
    title: row.title,
    mode: modeOf(row.document),
    asset_type: assetTypeOf(row.document),
    size: sizeOf(row.document),
    origin: row.origin,
    source_id: row.sourceId,
    is_draft: row.isDraft,
    favorite: row.favorite,
    folder_id: row.folderId,
    tags: tagsOf(row),
    trashed_at: row.trashedAt ? row.trashedAt.toISOString() : null,
    note: row.note,
    document: row.document,
    format: FORMAT,
    imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
    sent_at: row.sentAt ? row.sentAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

const fullDrawingSchema = z.object({
  id: z.number(),
  title: z.string(),
  mode: z.string(),
  asset_type: z.string(),
  size: z.string(),
  origin: z.enum(["user", "sunny"]),
  source_id: z.number().nullable(),
  is_draft: z.boolean(),
  favorite: z.boolean(),
  folder_id: z.number().nullable(),
  tags: z.array(z.string()),
  trashed_at: z.string().nullable(),
  note: z.string().nullable(),
  document: z.string(),
  format: z.string(),
  imageUrl: z.string().nullable(),
  sent_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

// ---- Undo/Redohistory (server-kept, survives reload and reopen) ----
// The stacks used to live only in page memory: strokes autosaved to the
// server, but the moment the board page reloaded (switching to a voice
// chat and back is enough) the history was empty and Undo went grey with
// the lines still on the paper. New strokes worked again until the next
// reload — exactly the "sometimes works, sometimes does not" the user reported.
const undoHistorySchema = z.object({ past: z.array(z.string()), future: z.array(z.string()) });
type UndoHistory = { past: string[]; future: string[] };
/** Document zones: newest 40 steps each way, oldest dropped past ~1.5M
 *  chars total so a huge imported mesh cannot bloat every save. */
function trimHistory(past: string[], future: string[], maxSteps = 40, maxChars = 1_500_000): UndoHistory {
  const p = past.slice(-maxSteps);
  const f = future.slice(0, maxSteps);
  const total = () => p.reduce((a, s) => a + s.length, 0) + f.reduce((a, s) => a + s.length, 0);
  while (total() > maxChars && p.length > 1) p.shift();
  while (total() > maxChars && f.length > 0) f.pop();
  return { past: p, future: f };
}
async function undoHistoryOf(ctx: Ctx, id: number | null | undefined): Promise<UndoHistory> {
  if (id == null) return { past: [], future: [] };
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.undoHistories).where(eq(schema.undoHistories.drawingId, id)).limit(1);
  const list = (s: string | undefined) => {
    try {
      const v = JSON.parse(s ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
  };
  return { past: list(row?.past), future: list(row?.future) };
}
async function storeUndoHistory(ctx: Ctx, id: number, h: UndoHistory) {
  const db = ctx.db<typeof schema>();
  const values = { drawingId: id, past: JSON.stringify(h.past), future: JSON.stringify(h.future), updatedAt: new Date() };
  await db.delete(schema.undoHistories).where(eq(schema.undoHistories.drawingId, id));
  if (h.past.length || h.future.length) await db.insert(schema.undoHistories).values(values);
}

async function storePng(ctx: Ctx, id: number, pngBase64: string): Promise<string | null> {
  if (!pngBase64) return null;
  const key = `drawings/${id}.png`;
  await ctx.blobs.put(key, base64ToBytes(pngBase64), { contentType: "image/png" });
  return key;
}

const AI_STYLES: Record<string, string> = {
  pixel: "pixel art style, crisp blocky pixels, limited palette, complete subject, clean background, sharp edges",
  product: "product design sketch, clear lines, explicit structure and proportions, pale clean background",
  three: "lightweight 3D render, low poly, clear depth, clean background",
  illustration: "illustration style, complete scene, pleasing palette",
};
const aiStyleSchema = z.enum(["pixel", "product", "three", "illustration"]);
const aiSizeSchema = z.enum(["square", "portrait", "landscape"]);
const aiImageSchema = z.object({
  id: z.number(),
  title: z.string(),
  prompt: z.string(),
  style: z.string(),
  size: z.string(),
  imageUrl: z.string().nullable(),
  // A current prompt+picture filed automatically before something
  // replaced it; it may be prompt-only when nothing had been generated.
  saved_current: z.boolean(),
  created_at: z.string(),
});
const aiCurrentSchema = z.object({
  prompt: z.string().max(1000), style: aiStyleSchema, size: aiSizeSchema,
});

function aiMeta(row: Pick<Row, "document">): { prompt: string; style: string; size: string; saved_current: boolean } | null {
  try {
    const doc = JSON.parse(row.document) as { kind?: string; ai?: boolean; prompt?: string; style?: string; size?: string; savedCurrent?: boolean };
    if (doc.kind !== "image" || !doc.ai) return null;
    return { prompt: doc.prompt ?? "", style: doc.style ?? "illustration", size: doc.size ?? "square", saved_current: doc.savedCurrent === true };
  } catch {
    return null;
  }
}

async function aiImage(ctx: Ctx, row: Row) {
  const meta = aiMeta(row);
  if (!meta) return null;
  return {
    id: row.id,
    title: row.title,
    ...meta,
    imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
    created_at: row.createdAt.toISOString(),
  };
}

async function aiState(ctx: Ctx) {
  const state = await ensureBoard(ctx);
  const db = ctx.db<typeof schema>();
  // AI-filtered and uncapped, not "newest works of every kind": every
  // generation is its own row, and a busy board must not push older
  // pictures out of the thumbnail history below the prompt.
  const rows = await db.select().from(schema.drawings)
    .where(and(
      like(schema.drawings.document, '%"kind":"image"%'),
      like(schema.drawings.document, '%"ai":true%'),
      isNull(schema.drawings.trashedAt),
    ))
    .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id));
  const history = [];
  for (const row of rows) {
    const image = await aiImage(ctx, row);
    if (image) history.push(image);
  }
  return {
    prompt: state.aiPrompt,
    style: state.aiStyle,
    size: state.aiSize,
    current: history.find((h) => h.id === state.aiImageId) ?? null,
    history,
    ai_link: state.aiLink,
    ai_link_layer_id: state.aiLinkLayerId,
  };
}

/** No overwrite popup: before a history pick, a new generation or a
 *  clear replaces the AI area's current content, that exact prompt +
 *  style/size + picture is filed in the Temporary folder as its own AI history
 *  record. An edited, never-generated prompt therefore survives with
 *  the picture it was sitting over (or on its own), and picking it back
 *  restores both. Content already exactly in the temp folder needs no
 *  duplicate. The picture blob is shared by reference; deleteRow only
 *  removes a blob when no other row still points at it. */
async function keepCurrentAiInTemp(
  ctx: Ctx,
  current?: { prompt: string; style: string; size: string },
  target?: Row | null,
  promptOnly = true,
): Promise<{ id: number | null; retention_days: number; message: string }> {
  const temp = await ensureTempFolder(ctx);
  const board = await ensureBoard(ctx);
  const prompt = current?.prompt ?? board.aiPrompt;
  const style = current?.style ?? board.aiStyle;
  const size = current?.size ?? board.aiSize;
  const found = await drawingById(ctx, board.aiImageId);
  const row = found && !found.trashedAt && aiMeta(found) ? found : null;
  const none = { id: null, retention_days: temp.retentionDays, message: "" };
  if (!row && (!prompt.trim() || !promptOnly)) return none;
  const sameWords = (meta: { prompt: string; style: string; size: string } | null) =>
    !!meta && meta.prompt.trim() === prompt.trim() && meta.style === style && meta.size === size;
  const targetMeta = target ? aiMeta(target) : null;
  // The pick changes nothing, or only adds its picture to the same words.
  if (target && sameWords(targetMeta) && (!row || row.id === target.id)) return none;
  const keptFor = temp.retentionDays > 0
    ? `${temp.retentionDays} days it can be selected back from AI history or the Temporary folder in Assets; move or favourite it to keep it longer`
    : "the Temporary folder does not automatically delete right now, so it can be selected back from AI history or Assets any time";
  if (row && sameWords(aiMeta(row)) && row.folderId === temp.id) {
    return { id: row.id, retention_days: temp.retentionDays, message: `The current content before replacement was already in the Temporary folder and will not be lost; ${keptFor}` };
  }
  const now = new Date();
  const [inserted] = await ctx.db<typeof schema>().insert(schema.drawings).values({
    title: prompt.trim()
      ? `${prompt.trim().slice(0, 28)} · before replacement`
      : `${(row?.title ?? "AI Image").slice(0, 71)} · before replacement`,
    document: JSON.stringify({ kind: "image", ai: true, prompt, style, size, savedCurrent: true }),
    imageBlobKey: row?.imageBlobKey ?? null,
    origin: "user",
    sourceId: row?.id ?? null,
    folderId: temp.id,
    tags: "[]",
    note: row
      ? "Automatically kept before current AI content was replaced by a new selection or generation: prompt, style, size and image are here; select this AI history item to bring it back."
      : "Automatically kept before the current AI prompt was replaced: no image had been generated yet, and prompt, style and size are here; select this AI history item to bring it back.",
    createdAt: now,
    updatedAt: now,
  }).returning({ id: schema.drawings.id });
  if (!inserted) throw new Error("Current content could not be filed in the Temporary folder first, so nothing was replaced. Try again.");
  return {
    id: inserted.id, retention_days: temp.retentionDays,
    message: row
      ? `The prompt and image before replacement were automatically filed in the Temporary folder and will not be lost; ${keptFor}`
      : `The prompt before replacement was automatically filed in the Temporary folder and will not be lost; ${keptFor}`,
  };
}

/** How many pictures this exact prompt/style/size has already produced.
 *  A repeat is a fresh draw, never an overwrite: the count only lets the
 *  generation request ask for a visibly different interpretation. */
async function aiGenerationCount(ctx: Ctx, prompt: string, style: string, size: string) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select({ document: schema.drawings.document }).from(schema.drawings)
    .where(and(
      like(schema.drawings.document, '%"kind":"image"%'),
      like(schema.drawings.document, '%"ai":true%'),
    ));
  return rows.filter((row) => {
    const meta = aiMeta(row);
    return !!meta && !meta.saved_current && meta.prompt === prompt && meta.style === style && meta.size === size;
  }).length;
}

type VideoDoc = {
  kind: "video";
  prompt: string;
  status: "pending" | "done" | "failed";
  error?: string;
  videoBlobKey?: string;
  sourceTitle?: string;
  imageBase64?: string;
  mimeType?: string;
};

function videoDoc(row: Row): VideoDoc | null {
  try {
    const doc = JSON.parse(row.document) as VideoDoc;
    return doc.kind === "video" ? doc : null;
  } catch {
    return null;
  }
}

const videoInfoSchema = z.object({
  status: z.string(),
  prompt: z.string(),
  error: z.string().nullable(),
  url: z.string().nullable(),
});

async function videoInfo(ctx: Ctx, row: Row) {
  const doc = videoDoc(row);
  if (!doc) return null;
  return {
    status: doc.status,
    prompt: doc.prompt,
    error: doc.error ?? null,
    url: doc.videoBlobKey ? await blobUrl(ctx, doc.videoBlobKey) : null,
  };
}

async function createVideoJob(
  ctx: Ctx,
  args: { sourceId: number | null; sourceTitle: string; prompt: string; imageBase64: string; mimeType: string },
) {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const doc: VideoDoc = { kind: "video", prompt: args.prompt, status: "pending", sourceTitle: args.sourceTitle };
  const [inserted] = await db
    .insert(schema.drawings)
    .values({
      title: `${args.prompt.slice(0, 24)} · video`,
      document: JSON.stringify(doc),
      origin: "sunny",
      sourceId: args.sourceId,
      ...(await placeForNewWork(ctx, await drawingById(ctx, args.sourceId))),
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.drawings.id });
  if (!inserted) throw new Error("Video task could not be saved. Try again.");
  await db.insert(schema.videoSourceImages).values({
    videoId: inserted.id, imageBase64: args.imageBase64, mimeType: args.mimeType,
  });
  const sourceKey = `videos/${inserted.id}-source.${args.mimeType === "image/png" ? "png" : "jpg"}`;
  await ctx.blobs.put(sourceKey, base64ToBytes(args.imageBase64), { contentType: args.mimeType });
  await db.update(schema.drawings).set({ imageBlobKey: sourceKey }).where(eq(schema.drawings.id, inserted.id));
  // One video per source drawing: drop superseded jobs now, but keep the
  // newest finished video watchable until this one actually succeeds.
  await pruneSourceVideos(ctx, inserted.id, args.sourceId, args.sourceTitle, true);
  const task = await ctx.agent.spawnTask(
    `TalkCanvas (slug: talkcanvas) video generation task, video id=${inserted.id}.` +
      `First call this space getVideoJob action (arguments {"id": ${inserted.id}), and get the user artwork imageBase64, mimeType and action prompt.` +
      "Decode imageBase64 to a local image file, then use a video generation tool to make exactly one video from this drawing, using the user action prompt verbatim, " +
      "animating the character or subject as prompted while preserving the original style and appearance; keep it short, about 5 seconds, at moderate resolution to save space. Do not generate a second video." +
      `On success call saveVideoResult with id=${inserted.id}, passing mp4Base64 as {"$file": "<generated video file path>"}.` +
      "If generation fails, also call saveVideoResult with the id and one English error explaining why.",
    { expectsAction: "saveVideoResult", dedupeKey: `video-${inserted.id}` },
  );
  if (!task.ok) {
    const failed: VideoDoc = { kind: "video", prompt: args.prompt, status: "failed", sourceTitle: args.sourceTitle, error: "Video task could not be sent. Try again." };
    await db.update(schema.drawings).set({ document: JSON.stringify(failed), updatedAt: new Date() }).where(eq(schema.drawings.id, inserted.id));
    ctx.invalidateQueries();
    return { id: inserted.id, status: "failed" };
  }
  ctx.invalidateQueries();
  return { id: inserted.id, status: "pending" };
}

/** The board must not keep pointing at a work that left its area. */
async function clearBoardPointers(ctx: Ctx, id: number) {
  const state = await boardRow(ctx);
  if (!state) return;
  await patchBoard(ctx, {
    ...(state.sketchId === id ? { sketchId: null } : {}),
    ...(state.pixelId === id ? { pixelId: null } : {}),
    ...(state.threeId === id ? { threeId: null } : {}),
    ...(state.aiImageId === id ? { aiImageId: null } : {}),
    ...(state.photoId === id ? { photoId: null } : {}),
    ...(state.audioId === id ? { audioId: null } : {}),
    ...(state.videoSourceId === id ? { videoSourceId: null } : {}),
    ...(state.pendingSourceId === id ? { pendingSourceId: null, pendingSince: null } : {}),
  });
}

/**
 * Temporary folderis the trash. Deleting a whole work — a photo, a recording, a
 * live frame, or any work in Assets — destroys nothing: the row moves
 * into the system Temporary folder marked deleted, leaves its own area's lists
 * and the board's pointers, and keeps its document, files, tags,
 * favourite mark and undo history exactly as they were. A shot deleted
 * as not good enough can be fetched back when the next ones turn out
 * worse: opening it, moving it to another folder, or favouriting it
 * restores it. Left in the bin, the folder's retention (7 days by
 * default, counted from the deletion) removes it for good in the daily
 * cleanup. Only that cleanup, an explicit permanent deletion of something already
 * in the bin, and the automatic rotations that were never a user
 * deletion (live frames rolling past 100, a video's newer version
 * replacing the old) call deleteRow.
 */
async function trashRow(ctx: Ctx, row: Row): Promise<boolean> {
  if (row.trashedAt) return false;
  const temp = await ensureTempFolder(ctx);
  const now = new Date();
  await ctx.db<typeof schema>().update(schema.drawings)
    .set({ folderId: temp.id, trashedAt: now, updatedAt: now })
    .where(eq(schema.drawings.id, row.id));
  await clearBoardPointers(ctx, row.id);
  return true;
}

/** Fetch a work back out of the bin. It stays in the Temporary folder as
 *  ordinary temp work, its retention counted from now, unless the
 *  caller is moving it somewhere permanent. */
async function restoreRow(ctx: Ctx, row: Row): Promise<Row> {
  if (!row.trashedAt) return row;
  const now = new Date();
  await ctx.db<typeof schema>().update(schema.drawings)
    .set({ trashedAt: null, updatedAt: now })
    .where(eq(schema.drawings.id, row.id));
  return { ...row, trashedAt: null, updatedAt: now };
}

/** When the daily cleanup removes this work for good, if ever. Retention
 *  belongs to the folder it sits in (unfiled and permanent folders never
 *  expire) and a Background original still in use is protected. Ordinary work
 *  counts from its last change and favourites are exempt; work in the
 *  bin counts from the deletion itself — the user said delete, so even
 *  a favourite goes when the days are up unless it is fetched back. */
function expiryOf(row: Row, folderMap: Map<number, FolderRow>, protectedIds: Set<number>): Date | null {
  const days = row.folderId == null ? 0 : folderMap.get(row.folderId)?.retentionDays ?? 0;
  if (days <= 0 || protectedIds.has(row.id)) return null;
  if (row.trashedAt) return new Date(row.trashedAt.getTime() + days * 86_400_000);
  return row.favorite ? null : new Date(row.updatedAt.getTime() + days * 86_400_000);
}

async function deleteRow(ctx: Ctx, id: number) {
  const db = ctx.db<typeof schema>();
  const row = await drawingById(ctx, id);
  if (row?.imageBlobKey) {
    // A before-replacement AI record shares its picture blob with the generation it
    // was sitting over; the bytes go only with the last row using them.
    const [other] = await db.select({ id: schema.drawings.id }).from(schema.drawings)
      .where(and(eq(schema.drawings.imageBlobKey, row.imageBlobKey), ne(schema.drawings.id, id))).limit(1);
    if (!other) await ctx.blobs.delete(row.imageBlobKey).catch(() => undefined);
  }
  // A copied work may still share a video/audio blob with its original
  // (only when the bytes could not be read back to copy them), so those
  // bytes also go only with the last row naming them in its document.
  const blobStillUsed = async (key: string) => {
    const [other] = await db.select({ id: schema.drawings.id }).from(schema.drawings)
      .where(and(like(schema.drawings.document, `%${key}%`), ne(schema.drawings.id, id))).limit(1);
    return Boolean(other);
  };
  const videoKey = row ? videoDoc(row)?.videoBlobKey : undefined;
  if (videoKey && !(await blobStillUsed(videoKey))) await ctx.blobs.delete(videoKey).catch(() => undefined);
  await db.delete(schema.videoSourceImages).where(eq(schema.videoSourceImages.videoId, id));
  await db.delete(schema.undoHistories).where(eq(schema.undoHistories.drawingId, id));
  await db.delete(schema.photoImages).where(eq(schema.photoImages.photoId, id));
  await db.delete(schema.audioFiles).where(eq(schema.audioFiles.audioId, id));
  const audioKey = row ? audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey : undefined;
  if (audioKey && !(await blobStillUsed(audioKey))) await ctx.blobs.delete(audioKey).catch(() => undefined);
  await db.delete(schema.drawings).where(eq(schema.drawings.id, id));
  await clearBoardPointers(ctx, id);
}

/**
 * A regenerated video overwrites the old one instead of piling up on the
 * server: each source drawing keeps only its newest video. Favourites are
 * never auto-deleted. While a new job is still generating, the newest
 * finished video stays watchable; it goes only once the new one succeeds.
 * (v1.7 undo review: video is a generation area, not an editor — the user
 * confirmed such areas need no undo stack, so this stays as designed:
 * favourite a video to keep it, other sources' videos stay in Assets.)
 */
async function pruneSourceVideos(
  ctx: Ctx,
  keepId: number,
  sourceId: number | null,
  sourceTitle: string | undefined,
  keepNewestDone: boolean,
) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.drawings)
    .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id));
  const same = rows.flatMap((row) => {
    const doc = videoDoc(row);
    if (!doc || row.id === keepId || row.favorite || row.trashedAt) return [];
    const sameSource = sourceId !== null
      ? row.sourceId === sourceId
      : row.sourceId === null && (doc.sourceTitle ?? "") === (sourceTitle ?? "");
    return sameSource ? [{ row, doc }] : [];
  });
  const watchableId = keepNewestDone
    ? same.find((v) => v.doc.status === "done" && v.doc.videoBlobKey)?.row.id
    : undefined;
  for (const v of same) {
    if (v.row.id !== watchableId) await deleteRow(ctx, v.row.id);
  }
}

/** Drawings the board is using right now, including every Background layer original.
 *  Retention passes includeMedia=false: a photo or recording left open in
 *  its zone still expires in the Temporary folder (only moving it to a project
 *  folder or favouriting keeps it), but a Background original stays protected —
 *  under any sketch, not just the open one, so a before linking version filed in
 *  the Temporary folder (or one the user then moved to a project folder) can
 *  never be selected back with a hole where its picture was. */
async function openIds(ctx: Ctx, includeMedia = true): Promise<Set<number>> {
  const state = await boardRow(ctx);
  const ids = new Set<number>();
  if (!state) return ids;
  [state.sketchId, state.pixelId, state.threeId, state.aiImageId,
    ...(includeMedia ? [state.photoId, state.audioId] : [])].forEach((id) => {
    if (id != null) ids.add(id);
  });
  const sketches = includeMedia
    ? [await drawingById(ctx, state.sketchId)].filter((r): r is Row => r != null)
    : await ctx.db<typeof schema>().select().from(schema.drawings)
      .where(like(schema.drawings.document, '%"drawingId"%'));
  for (const sketch of sketches) {
    try {
      const doc = JSON.parse(sketch.document) as {
        kind?: string;
        background?: { drawingId?: number };
        layers?: { image?: { drawingId?: number } | null }[];
      };
      if (doc.kind !== "sketch") continue;
      if (doc.background?.drawingId) ids.add(doc.background.drawingId);
      doc.layers?.forEach((l) => { if (l.image?.drawingId) ids.add(l.image.drawingId); });
    } catch { /* no picture layers */ }
  }
  return ids;
}


// ---- Photos ----
type PhotoDoc = {
  kind: "photo";
  width: number; height: number;
  originalName?: string; originalFormat?: string; storedFormat?: string;
  editLog?: string[];
  // The prompt below the photo, shared by user and Muse, plus its last write time;
  // the client uses time to keep a slow old poll from overwriting fresh text.
  sunnyRequest?: string; sunnyRequestAt?: number; sunnyStatus?: string; sunnyError?: string;
};
function photoDoc(row: Row): PhotoDoc | null {
  try {
    const doc = JSON.parse(row.document) as PhotoDoc;
    return doc.kind === "photo" ? doc : null;
  } catch { return null; }
}
function checkPhotoDocument(document: string): PhotoDoc {
  let doc: PhotoDoc;
  try { doc = JSON.parse(document) as PhotoDoc; } catch { throw new Error("Photo edit state is not valid JSON"); }
  if (doc.kind !== "photo") throw new Error("photo document kind must be photo");
  return doc;
}
const photoMimeSchema = z.enum(["image/jpeg", "image/png", "image/webp"]);
async function storePhotoImage(ctx: Ctx, id: number, imageBase64: string, mimeType: string) {
  const key = `photos/${id}-current`;
  await ctx.blobs.put(key, base64ToBytes(imageBase64), { contentType: mimeType });
  const db = ctx.db<typeof schema>();
  await db.delete(schema.photoImages).where(eq(schema.photoImages.photoId, id));
  await db.insert(schema.photoImages).values({ photoId: id, imageBase64, mimeType });
  await db.update(schema.drawings).set({ imageBlobKey: key }).where(eq(schema.drawings.id, id));
  return key;
}
// photoUndo: the previous picture itself, snapshotted on the server before
// an edit overwrites it (the bytes are already here, so nothing extra is
// uploaded). Newest 12 steps, byte-capped; stacks never leave the server,
// the client only ever sees how many steps there are.
const PHOTO_HISTORY_STEPS = 12;
type PhotoSnapshot = { imageBase64: string; mimeType: string; width: number; height: number };
function photoSnapshotOf(entry: string | undefined): PhotoSnapshot | null {
  try {
    const v = JSON.parse(entry ?? "") as Partial<PhotoSnapshot>;
    return v.imageBase64 && v.mimeType
      ? { imageBase64: v.imageBase64, mimeType: v.mimeType, width: v.width ?? 0, height: v.height ?? 0 }
      : null;
  } catch { return null; }
}
async function currentPhotoSnapshot(ctx: Ctx, id: number, doc: PhotoDoc): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const [image] = await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, id)).limit(1);
  return image
    ? JSON.stringify({ imageBase64: image.imageBase64, mimeType: image.mimeType, width: doc.width, height: doc.height })
    : null;
}
const historyCountsSchema = z.object({ past: z.number(), future: z.number() });
const countsOf = (h: UndoHistory) => ({ past: h.past.length, future: h.future.length });
const photoSummarySchema = z.object({
  id: z.number(), title: z.string(), origin: z.enum(["user", "sunny"]),
  source_id: z.number().nullable(), favorite: z.boolean(), note: z.string().nullable(),
  document: z.string(), imageUrl: z.string().nullable(),
  created_at: z.string(), updated_at: z.string(),
});
async function photoSummary(ctx: Ctx, row: Row) {
  return {
    id: row.id, title: row.title, origin: row.origin, source_id: row.sourceId,
    favorite: row.favorite, note: row.note, document: row.document,
    imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
    created_at: row.createdAt.toISOString(), updated_at: row.updatedAt.toISOString(),
  };
}

// ---- photo and Sketch link ----
// There really was a hidden linkage, and it only showed sometimes: a Background
// layer points at the photo's own id, and a photo edit rewrites that same
// row, so the sketch under it changed too — but the open page caches each
// Background picture once, so it only appeared after a reopen or on another
// screen. The user asked for a visible switch instead, off by default:
// off, taking/uploading/opening/editing a photo never touches Sketch (a
// photo already under a sketch is frozen to a copy before it is edited in
// place, so even a reopen shows the sketch exactly as it was); on, a new
// current photo goes into the layer chosen beside the switch (Background by
// default) and edits to the photo that is in the sketch follow. Linkage
// changes that one layer only: if a different photo replaces content
// there, just that layer's old content goes into the Temporary folder first
// (photo bytes frozen, seven days by default); every other layer, the
// Background included, stays in the original work. Editing the photo already
// in the sketch files no copy per
// stroke: the strokes are untouched and the photo's own undo walks back.
const photoLinkResultSchema = z.object({
  changed: z.boolean(),
  history_id: z.number().nullable(),
  retention_days: z.number(),
  message: z.string(),
  // Null is Background (very bottom, default); otherwise the existing layer chosen
  // beside the switch. No confirmation state: linkage runs at once,
  // changes that layer only, and files just its old content if any.
  layer_id: z.string().nullable(),
  layer_name: z.string(),
});
type PhotoLinkResult = z.infer<typeof photoLinkResultSchema>;
function photoLinkResult(
  retentionDays: number,
  patch: Partial<PhotoLinkResult> = {},
): PhotoLinkResult {
  return {
    changed: false, history_id: null, retention_days: retentionDays, message: "",
    layer_id: null, layer_name: "", ...patch,
  };
}
type SketchLayerDoc = {
  id: string; name: string; visible: boolean; opacity: number; shapes: unknown[];
  image: { drawingId: number; x: number; y: number; width: number; height: number } | null;
  photoLink?: boolean;
  aiLink?: boolean;
};
type SketchDocRow = Record<string, unknown> & {
  kind: "sketch"; width: number; height: number; originX: number; originY: number;
  layers: SketchLayerDoc[]; currentLayer: string;
};
const layerUid = () => Math.random().toString(36).slice(2, 9);
function sketchDocOf(row: Row): SketchDocRow | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(row.document) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (parsed.kind !== "sketch") return null;
  const round = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
  const width = Math.min(2700, Math.max(300, round(parsed.width, 900)));
  const height = Math.min(3300, Math.max(300, round(parsed.height, 1500)));
  const originX = Math.min(2000, Math.max(-2000, round(parsed.originX, 0)));
  const originY = Math.min(2000, Math.max(-2000, round(parsed.originY, 0)));
  const opacityOf = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0.1, v)) : 1;
  const imageOf = (raw: unknown): SketchLayerDoc["image"] => {
    const image = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const drawingId = typeof image.drawingId === "number" && Number.isInteger(image.drawingId) && image.drawingId > 0
      ? image.drawingId : null;
    return drawingId
      ? {
          drawingId,
          x: round(image.x, originX), y: round(image.y, originY),
          width: Math.min(2700, Math.max(1, round(image.width, width))),
          height: Math.min(3300, Math.max(1, round(image.height, height))),
        }
      : null;
  };
  let layers: SketchLayerDoc[];
  if (Array.isArray(parsed.layers) && parsed.layers.length) {
    layers = parsed.layers.slice(0, 12).map((raw, i) => {
      const l = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const image = imageOf(l.image);
      return {
        id: typeof l.id === "string" && l.id.trim() ? l.id : layerUid(),
        name: typeof l.name === "string" && l.name.trim() ? l.name.trim().slice(0, 24) : `Layer ${i + 1}`,
        visible: l.visible !== false,
        opacity: opacityOf(l.opacity),
        shapes: Array.isArray(l.shapes) ? l.shapes : [],
        image,
        ...(l.photoLink === true && image ? { photoLink: true } : {}),
        ...(l.aiLink === true && image && l.photoLink !== true ? { aiLink: true } : {}),
      };
    });
  } else {
    // Old flat sketch, migrated the way the board migrates it.
    const bg = (parsed.background && typeof parsed.background === "object" ? parsed.background : {}) as Record<string, unknown>;
    const image = imageOf(bg);
    layers = [
      ...(image ? [{ id: layerUid(), name: "Background", visible: bg.visible !== false, opacity: opacityOf(bg.opacity), shapes: [], image }] : []),
      { id: layerUid(), name: "Layer 1", visible: true, opacity: 1, shapes: Array.isArray(parsed.shapes) ? parsed.shapes : [], image: null },
    ];
  }
  const current = layers.find((l) => l.id === parsed.currentLayer) ?? layers[layers.length - 1];
  const doc: SketchDocRow = {
    ...parsed, kind: "sketch", width, height, originX, originY, layers,
    currentLayer: current?.id ?? "",
  };
  syncSketchCompat(doc);
  return doc;
}
function uniqueSketchLayerName(layers: SketchLayerDoc[], base: string): string {
  const names = layers.map((l) => l.name);
  if (base !== "Layer" && !names.includes(base)) return base;
  for (let n = base === "Layer" ? 1 : 2; ; n++) {
    if (!names.includes(`${base} ${n}`)) return `${base} ${n}`;
  }
}
/** One frozen copy of a photo's current bytes, shared by every sketch
 *  that pointed at it. It stays protected from cleanup for as long as a
 *  sketch still has it underneath (see openIds). */
async function frozenPhotoCopy(ctx: Ctx, photo: Row, cache: Map<number, number>): Promise<number> {
  const kept = cache.get(photo.id);
  if (kept) return kept;
  const doc = photoDoc(photo);
  const db = ctx.db<typeof schema>();
  const [image] = doc
    ? await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, photo.id)).limit(1)
    : [];
  if (!doc || !image) return photo.id;
  const now = new Date();
  const [inserted] = await db.insert(schema.drawings).values({
    title: `${photo.title} · SketchBackground`.slice(0, 80),
    document: JSON.stringify({
      ...doc, sunnyRequest: "", sunnyStatus: "idle", sunnyError: "",
      editLog: [...(doc.editLog ?? []).slice(-39), "Frozen Sketch background copy: later Photos edits do not change this"],
    }),
    sourceId: photo.id, folderId: (await ensureTempFolder(ctx)).id, tags: "[]",
    createdAt: now, updatedAt: now,
  }).returning({ id: schema.drawings.id });
  if (!inserted) return photo.id;
  await storePhotoImage(ctx, inserted.id, image.imageBase64, image.mimeType);
  cache.set(photo.id, inserted.id);
  return inserted.id;
}
/** The same sketch with every photo layer pointing at a frozen copy, so
 *  editing those photos later can never rewrite this version. AI pictures
 *  are never edited in place, so they need no copy. */
async function frozenSketchDoc(ctx: Ctx, doc: SketchDocRow, cache = new Map<number, number>()): Promise<SketchDocRow> {
  const layers: SketchLayerDoc[] = [];
  for (const layer of doc.layers) {
    const row = layer.image ? await drawingById(ctx, layer.image.drawingId) : null;
    layers.push(row && layer.image && photoDoc(row)
      ? { ...layer, image: { ...layer.image, drawingId: await frozenPhotoCopy(ctx, row, cache) } }
      : layer);
  }
  const next: SketchDocRow = { ...doc, layers };
  syncSketchCompat(next);
  return next;
}
/** With linking off, a photo edited in place must not move any sketch that has
 *  it underneath — not the open one, not one filed in a folder, not after
 *  a reopen. Repoint those sketches at one frozen copy first. */
async function freezePhotoInSketches(ctx: Ctx, photoId: number): Promise<void> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.drawings)
    .where(like(schema.drawings.document, '%"drawingId"%'));
  const cache = new Map<number, number>();
  for (const row of rows) {
    const doc = sketchDocOf(row);
    if (!doc?.layers.some((l) => l.image?.drawingId === photoId)) continue;
    const frozen = await frozenSketchDoc(ctx, doc, cache);
    // Bumping updated_at is what tells an open screen its copy is behind;
    // without it the next stroke would autosave the live photo id back.
    await db.update(schema.drawings)
      .set({ document: JSON.stringify(frozen), updatedAt: new Date() })
      .where(eq(schema.drawings.id, row.id));
  }
}
/** The sketch with a linked picture in its chosen layer, or why not.
 *  Linkage changes that one layer only. An existing layer id is the
 *  target exactly where it sits: a different picture replaces that
 *  layer's old content (returned so the caller can file just that layer
 *  in the Temporary folder first), while every other layer — the Background
 *  included — keeps its picture, strokes, order and settings. That is
 *  what lets an AI picture sit on a layer above an existing Background.
 *  Null is the default Background: the marked layer already at the very
 *  bottom, or a new linkage layer created there without touching the
 *  layers above it. The same picture already in the target keeps that
 *  layer's strokes; only visibility/opacity/selection may follow the
 *  operation. An id the open sketch no longer has falls back to Background.
 *  Null back means nothing needs to change. */
function sketchWithLinkedImage(
  doc: SketchDocRow,
  imageId: number,
  kind: "photo" | "ai",
  targetLayerId: string | null,
  opts: { opacity: number; selection: "keep" | "target" | "drawing"; preserveSame: boolean },
): {
  doc: SketchDocRow; layerId: string | null; layerName: string;
  replacedLayer: SketchLayerDoc | null;
} | { error: string } | null {
  const mark = kind === "photo" ? "photoLink" as const : "aiLink" as const;
  const sheet = { drawingId: imageId, x: doc.originX, y: doc.originY, width: doc.width, height: doc.height };
  const selected = targetLayerId ? doc.layers.find((l) => l.id === targetLayerId) : undefined;
  // Default means the bottom itself, never a marked layer higher up
  // dragged down over the user's order.
  const slot = !selected && doc.layers[0]?.[mark] === true ? doc.layers[0] : undefined;
  if (opts.preserveSame) {
    // Editing the same photo already in the chosen layer follows it
    // where it is: a layer the user hid or faded stays that way.
    const correct = selected
      ? selected[mark] === true && selected.image?.drawingId === imageId
      : !!slot && slot.image?.drawingId === imageId;
    if (correct) return null;
  }
  if (!selected && !slot && doc.layers.length >= 12) {
    return { error: `Sketch already has 12 layers, so the ${kind === "photo" ? "photo" : "AI image"} was not linked; delete a layer or choose an existing layer in the link switch. Original Sketch content is untouched` };
  }
  const existing = selected ?? slot;
  const samePicture = existing?.image?.drawingId === imageId;
  const replacedLayer = existing && !samePicture && (existing.image || existing.shapes.length)
    ? existing
    : null;
  const targetOf = (l: SketchLayerDoc): SketchLayerDoc => ({
    id: l.id, name: l.name, visible: true, opacity: opts.opacity,
    // A different picture replaces this layer, not the sketch: its old
    // image and strokes are the one layer filed in the Temporary folder.
    shapes: samePicture ? l.shapes : [],
    image: sheet,
    ...(kind === "photo" ? { photoLink: true } : { aiLink: true }),
  });
  let target: SketchLayerDoc;
  let layers: SketchLayerDoc[];
  if (existing) {
    target = targetOf(existing);
    layers = doc.layers.map((l) => (l.id === existing.id ? target : l));
  } else {
    target = targetOf({
      id: layerUid(),
      name: uniqueSketchLayerName(doc.layers, kind === "photo" ? "photo link" : "AI Image"),
      visible: true, opacity: opts.opacity, shapes: [], image: null,
    });
    layers = [target, ...doc.layers];
  }
  if (JSON.stringify(layers) === JSON.stringify(doc.layers)) return null;
  const drawing = layers.find((l) => l.id === doc.currentLayer && !l.image)
    ?? [...layers].reverse().find((l) => !l.image);
  const currentLayer = opts.selection === "target"
    ? target.id
    : opts.selection === "drawing"
      ? drawing?.id ?? target.id
      : layers.some((l) => l.id === doc.currentLayer) ? doc.currentLayer : target.id;
  const next: SketchDocRow = { ...doc, layers, currentLayer };
  syncSketchCompat(next);
  return {
    doc: next,
    layerId: selected?.id ?? null,
    layerName: selected ? selected.name : "Background (very bottom)",
    replacedLayer,
  };
}
/** File just the layer a linkage is about to replace — never the whole
 *  sketch. The archive is a one-layer sketch on the same sheet, photo
 *  bytes frozen, in the Temporary folder with retention counted from now;
 *  the original work stays open with every other layer in place, and
 *  its undo stack also walks back to before the linkage. */
async function keepReplacedLayerInTemp(
  ctx: Ctx,
  row: Row,
  doc: SketchDocRow,
  layer: SketchLayerDoc | null,
  temp: Awaited<ReturnType<typeof ensureTempFolder>>,
  what: string,
  now: Date,
): Promise<number | null> {
  if (!layer) return null;
  const only: SketchDocRow = { ...doc, layers: [layer], currentLayer: layer.id };
  syncSketchCompat(only);
  const frozen = await frozenSketchDoc(ctx, only);
  const suffix = ` · “${layer.name}”before linking`;
  const [inserted] = await ctx.db<typeof schema>().insert(schema.drawings).values({
    title: `${row.title.slice(0, Math.max(0, 80 - suffix.length))}${suffix}`,
    document: JSON.stringify(frozen),
    origin: row.origin,
    sourceId: row.id,
    favorite: row.favorite,
    folderId: temp.id,
    tags: row.tags,
    note: `This is the original content of “${layer.name}” before ${what}; only this layer was kept. Other Sketch layers including Background remain in the original work, and the whole sketch did not enter the Temporary folder. Open it to view this layer alone, or Undo the original to return before linking.`,
    createdAt: now,
    updatedAt: now,
  }).returning({ id: schema.drawings.id });
  if (!inserted) throw new Error("This layer original content could not be filed in the Temporary folder first, so nothing was linked and Sketch is untouched.");
  return inserted.id;
}
function replacedLayerKeptText(favorite: boolean, retentionDays: number): string {
  return favorite
    ? "it is favourited, will not be automatically deleted, and can be found in the Temporary folder in Assets any time"
    : retentionDays > 0
      ? `${retentionDays} days this layer can be found in the Temporary folder in Assets (move or favourite it to keep it longer), then it is automatically deleted if left there`
      : "the Temporary folder does not automatically delete right now, so this layer can be found in Assets any time";
}
function sketchWithPhoto(
  doc: SketchDocRow,
  photoId: number,
  mode: "link" | "trace",
  targetLayerId: string | null,
) {
  return sketchWithLinkedImage(doc, photoId, "photo", targetLayerId, mode === "link"
    ? { opacity: 1, selection: "keep", preserveSame: true }
    : { opacity: 0.45, selection: "drawing", preserveSame: false });
}
/** Bring a photo into the open sketch's chosen layer, in place. Only
 *  that layer changes: its old content, if a different photo replaces
 *  it, is filed alone in the Temporary folder first; the original work, its
 *  folder/title/tags and every other layer (Background included) stay exactly
 *  where they were, with the previous document on the undo stack. */
async function putPhotoIntoSketch(
  ctx: Ctx,
  photoId: number,
  mode: "link" | "trace",
  targetLayerId?: string | null,
): Promise<PhotoLinkResult> {
  const temp = await ensureTempFolder(ctx);
  const quiet = photoLinkResult(temp.retentionDays);
  const photo = await drawingById(ctx, photoId);
  if (!photo || !photoDoc(photo)) return quiet;
  const db = ctx.db<typeof schema>();
  const board = await ensureBoard(ctx);
  const open = await drawingById(ctx, board.sketchId);
  const row = open && !open.trashedAt && modeOf(open.document) === "sketch" ? open : null;
  const blank: SketchDocRow = (() => {
    const layer: SketchLayerDoc = { id: layerUid(), name: "Layer 1", visible: true, opacity: 1, shapes: [], image: null };
    const doc: SketchDocRow = {
      kind: "sketch", width: 900, height: 1500, originX: 0, originY: 0,
      layers: [layer], currentLayer: layer.id,
    };
    syncSketchCompat(doc);
    return doc;
  })();
  const doc = (row ? sketchDocOf(row) : null) ?? blank;
  const made = sketchWithPhoto(doc, photoId, mode, targetLayerId === undefined ? board.photoLinkLayerId : targetLayerId);
  if (!made || (!("error" in made) && JSON.stringify(made.doc) === JSON.stringify(doc))) return quiet;
  if ("error" in made) return { ...quiet, message: made.error };
  const now = new Date();
  let id = row?.id ?? null;
  let historyId: number | null = null;
  if (id == null) {
    const [inserted] = await db.insert(schema.drawings).values({
      title: "Sketch draft", document: JSON.stringify(made.doc), isDraft: true,
      folderId: temp.id, tags: "[]", createdAt: now, updatedAt: now,
    }).returning({ id: schema.drawings.id });
    if (!inserted) return { ...quiet, message: "Photo was not linked to Sketch. Try again" };
    id = inserted.id;
  } else if (row) {
    try {
      historyId = await keepReplacedLayerInTemp(
        ctx, row, doc, made.replacedLayer, temp,
        mode === "link" ? "Photo linked to selected Sketch layer" : "Photo placed translucently in selected Sketch layer for tracing",
        now,
      );
    } catch (e) {
      return { ...quiet, message: e instanceof Error ? e.message : "This layer original content could not be filed in the Temporary folder first, so nothing was linked and Sketch is untouched." };
    }
    const history = await undoHistoryOf(ctx, id);
    await storeUndoHistory(ctx, id, trimHistory([...history.past, JSON.stringify(doc)], []));
    await db.update(schema.drawings)
      .set({ document: JSON.stringify(made.doc), isDraft: true, trashedAt: null, updatedAt: now })
      .where(eq(schema.drawings.id, id));
  }
  await patchBoard(ctx, { sketchId: id, pendingPhotoLink: null });
  ctx.invalidateQueries();
  const done = mode === "link"
    ? `Photo linked to Sketch “${made.layerName}”`
    : `Photo placed translucently in Sketch “${made.layerName}” for tracing`;
  return {
    ...quiet, changed: true, history_id: historyId,
    layer_id: made.layerId, layer_name: made.layerName,
    message: historyId != null && row
      ? `${done}; only this layer changed, and other layers including Background remain untouched. Its original content was first filed separately in the Temporary folder; ${replacedLayerKeptText(row.favorite, temp.retentionDays)}, and Undo in the original returns before linking`
      : `${done}; only this layer changed, and other layers including Background remain untouched`,
  };
}
/** A photo became the current one: with the switch on it links over,
 *  with it off Sketch is not even looked at. */
async function linkCurrentPhoto(ctx: Ctx, photoId: number): Promise<PhotoLinkResult> {
  const board = await ensureBoard(ctx);
  if (!board.photoLink) {
    return photoLinkResult((await ensureTempFolder(ctx)).retentionDays);
  }
  return putPhotoIntoSketch(ctx, photoId, "link");
}
/** A photo is about to be rewritten in place (an edit, or its undo).
 *  Off: freeze it out of every sketch first. On: a photo not in the open
 *  sketch links over before the edit, so the previous sketch filed in the
 *  Temporary folder is really the one from before; a photo already in there
 *  simply follows, strokes untouched, no copy per stroke. */
async function beforePhotoRewrite(ctx: Ctx, photoId: number): Promise<PhotoLinkResult> {
  const board = await ensureBoard(ctx);
  if (!board.photoLink) {
    await freezePhotoInSketches(ctx, photoId);
    return photoLinkResult((await ensureTempFolder(ctx)).retentionDays);
  }
  return putPhotoIntoSketch(ctx, photoId, "link");
}
async function quietPhotoLink(ctx: Ctx): Promise<PhotoLinkResult> {
  return photoLinkResult((await ensureTempFolder(ctx)).retentionDays);
}
/** A chosen linkage layer must be a layer of the sketch open now; null
 *  is always Background (very bottom, default). */
async function checkedLinkLayerId(
  ctx: Ctx,
  board: Awaited<ReturnType<typeof ensureBoard>>,
  layerId: string | null,
): Promise<{ id: string | null; name: string }> {
  if (!layerId) return { id: null, name: "Background (very bottom)" };
  const open = await drawingById(ctx, board.sketchId);
  const doc = open && !open.trashedAt ? sketchDocOf(open) : null;
  const layer = doc?.layers.find((l) => l.id === layerId);
  if (!layer) throw new Error("This layer is no longer in the current Sketch, so the link layer was left unchanged. Choose another or Background (very bottom).");
  return { id: layer.id, name: layer.name };
}
async function currentPhotoRow(ctx: Ctx, board: Awaited<ReturnType<typeof ensureBoard>>) {
  const open = await drawingById(ctx, board.photoId);
  if (open && !open.trashedAt && photoDoc(open)) return open;
  return (await ctx.db<typeof schema>().select().from(schema.drawings)
    .where(and(like(schema.drawings.document, '%"kind":"photo"%'), isNull(schema.drawings.trashedAt)))
    .orderBy(desc(schema.drawings.updatedAt), desc(schema.drawings.id)).limit(20))
    .find((r) => photoDoc(r)) ?? null;
}

// ---- AI Image and Sketch one-way link ----
// A prompt has no way back from strokes, so this linkage only ever runs
// AI Image → Sketch: the switch (off by default) offers the current AI picture,
// each new generation and each picked history record to the sketch, and
// the two manual buttons (Put on board to keep drawing / Translucent tracing) travel the same road.
// Sketch edits never touch the AI picture, prompt or history. The layer
// rule is the photo one: Background at the very bottom by default, or the
// existing layer chosen beside the AI switch. There is no confirmation
// popup and the whole sketch is never filed away: only the chosen layer
// changes, just its old content goes to the Temporary folder if a different
// picture replaces it, and every other layer — Background included — stays.
const aiLinkResultSchema = z.object({
  ok: z.boolean(),
  changed: z.boolean(),
  history_id: z.number().nullable(),
  retention_days: z.number(),
  sketch_id: z.number().nullable(),
  message: z.string(),
  layer_id: z.string().nullable(),
  layer_name: z.string(),
});
type AiLinkResult = z.infer<typeof aiLinkResultSchema>;
async function putAiIntoSketch(
  ctx: Ctx,
  imageId: number,
  mode: "draw" | "trace",
  targetLayerId?: string | null,
): Promise<AiLinkResult> {
  const temp = await ensureTempFolder(ctx);
  const board = await ensureBoard(ctx);
  const quiet: AiLinkResult = {
    ok: false, changed: false, history_id: null,
    retention_days: temp.retentionDays, sketch_id: board.sketchId, message: "",
    layer_id: null, layer_name: "",
  };
  const found = await drawingById(ctx, imageId);
  if (!found || !aiMeta(found)) return { ...quiet, message: "This AI image was not found; original Sketch content is untouched" };
  if (!found.imageBlobKey) return { ...quiet, message: "This item only has a prompt kept before replacement and no image yet; generate one before linking. Original Sketch content is untouched" };
  const image = await restoreRow(ctx, found);
  const db = ctx.db<typeof schema>();
  const open = await drawingById(ctx, board.sketchId);
  const row = open && !open.trashedAt && modeOf(open.document) === "sketch" ? open : null;
  const blank: SketchDocRow = (() => {
    const layer: SketchLayerDoc = { id: layerUid(), name: "Layer 1", visible: true, opacity: 1, shapes: [], image: null };
    const doc: SketchDocRow = {
      kind: "sketch", width: 900, height: 1500, originX: 0, originY: 0,
      layers: [layer], currentLayer: layer.id,
    };
    syncSketchCompat(doc);
    return doc;
  })();
  const doc = (row ? sketchDocOf(row) : null) ?? blank;
  const wantedLayerId = targetLayerId === undefined ? board.aiLinkLayerId : targetLayerId;
  const selectedLayer = wantedLayerId ? doc.layers.find((l) => l.id === wantedLayerId) : undefined;
  const layerId = selectedLayer?.id ?? null;
  const layerName = selectedLayer ? selectedLayer.name : "Background (very bottom)";
  const madeResult = sketchWithLinkedImage(doc, image.id, "ai", wantedLayerId, mode === "trace"
    ? { opacity: 0.45, selection: "drawing", preserveSame: false }
    : { opacity: 1, selection: "target", preserveSame: false });
  if (!madeResult) {
    return {
      ...quiet, ok: true, layer_id: layerId, layer_name: layerName,
      message: `This AI image is already in Sketch “${layerName}”; original Sketch content is untouched`,
    };
  }
  if ("error" in madeResult) return { ...quiet, layer_id: layerId, layer_name: layerName, message: madeResult.error };
  const made = madeResult.doc;
  const now = new Date();
  const done = mode === "trace"
    ? `AI image placed translucently in Sketch “${madeResult.layerName}” for tracing; only this layer changed, and other layers including Background remain untouched`
    : `AI image sent to Sketch “${madeResult.layerName}”, now the selected layer for direct drawing and erasing; only this layer changed, and other layers including Background remain untouched`;
  let id = row?.id ?? null;
  let historyId: number | null = null;
  if (id == null) {
    const [inserted] = await db.insert(schema.drawings).values({
      title: "Sketch draft", document: JSON.stringify(made), isDraft: true,
      folderId: temp.id, tags: "[]", createdAt: now, updatedAt: now,
    }).returning({ id: schema.drawings.id });
    if (!inserted) return { ...quiet, message: "AI image was not sent to Sketch. Try again" };
    id = inserted.id;
  } else if (row) {
    try {
      historyId = await keepReplacedLayerInTemp(
        ctx, row, doc, madeResult.replacedLayer, temp,
        "AI image one-way linked to selected Sketch layer", now,
      );
    } catch (e) {
      return { ...quiet, sketch_id: row.id, message: e instanceof Error ? e.message : "This layer original content could not be filed in the Temporary folder first, so nothing was linked and Sketch is untouched." };
    }
    const history = await undoHistoryOf(ctx, id);
    await storeUndoHistory(ctx, id, trimHistory([...history.past, JSON.stringify(doc)], []));
    await db.update(schema.drawings)
      .set({ document: JSON.stringify(made), isDraft: true, trashedAt: null, updatedAt: now })
      .where(eq(schema.drawings.id, id));
  }
  await patchBoard(ctx, { sketchId: id });
  ctx.invalidateQueries();
  return {
    ...quiet, ok: true, changed: true, history_id: historyId, sketch_id: id,
    layer_id: madeResult.layerId, layer_name: madeResult.layerName,
    message: historyId != null && row
      ? `${done}. Its original content was first filed separately in the Temporary folder; ${replacedLayerKeptText(row.favorite, temp.retentionDays)}, and Undo in the original returns before linking`
      : done,
  };
}



// ---- Live Video frames ----
// One frame every 1.5 seconds, each a real work in the system Temporary folder
// (7 days by default, the daily cleanup plus pruneLiveFrames enforce it),
// rolling: only the newest 100 unfavourited frames stay, about 150 seconds.
// Picking one for Photos copies its bytes into a new photo, so the copy
// survives the roll. Favourites are exempt, as everywhere else.
const LIVE_FRAME_LIMIT = 100;
type LiveFrameDoc = { kind: "liveframe"; width: number; height: number };
function liveFrameDoc(row: Row): LiveFrameDoc | null {
  try {
    const doc = JSON.parse(row.document) as LiveFrameDoc;
    return doc.kind === "liveframe" ? doc : null;
  } catch { return null; }
}
async function liveFrameRows(ctx: Ctx): Promise<Row[]> {
  const temp = await ensureTempFolder(ctx);
  const rows = await ctx.db<typeof schema>().select().from(schema.drawings)
    .where(like(schema.drawings.document, '%"kind":"liveframe"%'))
    .orderBy(asc(schema.drawings.createdAt), asc(schema.drawings.id));
  return rows.filter((r) => r.folderId === temp.id && !r.trashedAt && liveFrameDoc(r));
}
/** The pre-v1.2 single latest frame becomes the first frame in the folder. */
async function adoptLegacyLiveFrame(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const [legacy] = await db.select().from(schema.liveFrame).where(eq(schema.liveFrame.id, 1)).limit(1);
  if (!legacy) return;
  const temp = await ensureTempFolder(ctx);
  const [ins] = await db.insert(schema.drawings).values({
    title: "Live frame (previous latest frame)",
    document: JSON.stringify({ kind: "liveframe", width: 0, height: 0 }),
    folderId: temp.id, tags: "[]", createdAt: legacy.capturedAt, updatedAt: legacy.capturedAt,
  }).returning({ id: schema.drawings.id });
  if (ins) await storePhotoImage(ctx, ins.id, legacy.imageBase64, legacy.mimeType);
  await db.delete(schema.liveFrame).where(eq(schema.liveFrame.id, 1));
}
/** Expired frames go, then the oldest beyond the newest 100. Returns what is left. */
async function pruneLiveFrames(ctx: Ctx): Promise<{ rows: Row[]; deleted: number[] }> {
  const temp = await ensureTempFolder(ctx);
  let rows = await liveFrameRows(ctx);
  const deleted: number[] = [];
  if (temp.retentionDays > 0) {
    const cutoff = Date.now() - temp.retentionDays * 86_400_000;
    // updated_at, not captured_at: the two are the same for a frame nobody
    // touched, and a frame fetched back out of the bin starts its days
    // again instead of being pruned the moment it returns.
    for (const row of rows.filter((r) => !r.favorite && r.updatedAt.getTime() < cutoff)) {
      await deleteRow(ctx, row.id); deleted.push(row.id);
    }
    rows = rows.filter((r) => !deleted.includes(r.id));
  }
  // The roll drops the longest-untouched first, so a frame just fetched
  // back out of the bin is not the one the next capture pushes out.
  const rolling = rows.filter((r) => !r.favorite)
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.id - b.id);
  for (const row of rolling.slice(0, Math.max(0, rolling.length - LIVE_FRAME_LIMIT))) {
    await deleteRow(ctx, row.id); deleted.push(row.id);
  }
  return { rows: rows.filter((r) => !deleted.includes(r.id)), deleted };
}
const liveFrameSchema = z.object({
  id: z.number(), title: z.string(),
  // number counts from the oldest frame still kept, from_newest from the
  // latest (1 is the latest); both shift as frames roll, id and time do not.
  number: z.number(), from_newest: z.number(),
  captured_at: z.string(), imageUrl: z.string().nullable(),
  width: z.number(), height: z.number(), favorite: z.boolean(),
});
async function liveFrameSummaries(ctx: Ctx, rows: Row[]) {
  return Promise.all(rows.map(async (row, i) => {
    const doc = liveFrameDoc(row);
    return {
      id: row.id, title: row.title, number: i + 1, from_newest: rows.length - i,
      captured_at: row.createdAt.toISOString(),
      imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
      width: doc?.width ?? 0, height: doc?.height ?? 0, favorite: row.favorite,
    };
  }));
}

// ---- Audio ----
type AudioDoc = {
  kind: "audio"; duration: number; originalName?: string; originalFormat?: string;
  storedFormat?: string; audioBlobKey?: string; editLog?: string[]; transcript?: string;
  sunnyRequest?: string; sunnyStatus?: string; sunnyError?: string; sourceNote?: string;
  // Generation scheme: which scheme made this one (music or sfx) and the exact
  // description it was made from, so several schemes for one description
  // sit together in Scheme comparison and the user can hear which fits.
  generationScheme?: string; generationSchemeLabel?: string; generationPrompt?: string;
  generationKind?: "music" | "sfx";
  // The file this was made to go with (Match selected sound, on by default in
  // the settings sheet): the one file picked in the sound list, when there
  // was one. Field name kept from when it was always the newest recording.
  generationRecordingId?: number;
  // Where this file sits in the sound list. One row per sound and nothing
  // is ever overwritten: the original recording/upload stays exactly as
  // it came in, every processing (manual or Muse) lands as its own
  // "processed" row, every generation or found file as its own row too,
  // so the user can go back to the original and try another way. Rows
  // from before this field are told apart by sourceId / generationScheme.
  soundKind?: "original" | "processed" | "generated" | "free";
  // For a processed row: the title of the file it was made from and what
  // was done, so the list reads without chasing ids.
  derivedFromTitle?: string; processLabel?: string;
  // Speech read by a Voice pack: which pack (name kept in words, so deleting
  // the pack later never blanks the row) and the exact text it read.
  voicePackId?: number; voicePackName?: string; spokenText?: string;
};
/** The music generation schemes the user can tick, one independent audio
 *  per ticked scheme. Every one is a synthesis method the cloud machine
 *  can really run (Python waveform synthesis + FFmpeg, or an available
 *  open-source audio tool) — different timbres and arrangements, never a
 *  claimed AI model or a real instrument recording that is not there. */
const MUSIC_SCHEMES = {
  melody: {
    label: "Melody synthesis",
    how: "Melody synthesis: soft synthesised voices, clear memorable lead, chord pad, bass following harmony and light drums, fully arranged like ordinary level music",
  },
  chiptune: {
    label: "8-bit chiptune",
    how: "8-bit chiptune: square-wave lead, triangle bass, square arpeggio and noise drums only, crisp without muddy reverb, like an old game console",
  },
  piano: {
    label: "Piano style",
    how: "Piano-style synthesis: decaying harmonics make a piano-like voice, not a real piano recording, melody with arpeggiated chords and optional light strings, lyrical and clean without heavy drum machine beats",
  },
  ambient: {
    label: "Ambient",
    how: "Ambient: slowly changing sustained pads, sparse high accents and large reverb, no strong beat or attention-grabbing lead, suitable as a background loop",
  },
  electronic: {
    label: "Electronic rhythm",
    how: "Electronic rhythm: synth bass line, drum-machine kick/snare/hat and fast arpeggios, strong pulse and drive for action levels",
  },
  orchestral: {
    label: "Orchestral arrangement",
    how: "Orchestral arrangement: synthesised sustained string-like parts, brass-like lead, bass and timpani-like accents, all synthetic rather than a real orchestra, grand and layered for castles and boss fights",
  },
} as const;
type MusicScheme = keyof typeof MUSIC_SCHEMES;
/** The same idea for sound effects, chosen in the same little settings sheet. */
const SFX_SCHEMES = {
  realistic: {
    label: "Realistic synthesis",
    how: "Realistic synthesis: noise, filters and envelopes simulate described materials such as metal, wood, water and wind, as realistic as possible without claiming a real recording",
  },
  retro: {
    label: "8-bit retro",
    how: "8-bit retro: short square, triangle and noise electronic sounds, old-console beeps, jumps and coins",
  },
  cartoon: {
    label: "Cartoon exaggeration",
    how: "Cartoon exaggeration: wide pitch slides and springy envelopes for bouncy, comic animated effects",
  },
  ui: {
    label: "Interface cues",
    how: "Interface cues: clean short sine or bell-like tones, brief, clear and gentle for buttons, confirmation and rewards",
  },
  cinematic: {
    label: "Cinematic",
    how: "Cinematic: layered sound, low impacts and large reverb, heavy and grand for explosions, doors and boss entrances",
  },
} as const;
type SfxScheme = keyof typeof SFX_SCHEMES;
const audioGenerationSchema = z.object({
  music: z.array(z.enum(["melody", "chiptune", "piano", "ambient", "electronic", "orchestral"])),
  sfx: z.array(z.enum(["realistic", "retro", "cartoon", "ui", "cinematic"])),
  // Match selected sound: on by default, the user can untick it in the sheet.
  with_recording: z.boolean(),
});
/** The ticked schemes from the settings sheet, kept in the shared board
 *  settings so every device generates the same way; defaults when the
 *  user has never opened the sheet. */
function audioGenerationSettings(settings: string): z.infer<typeof audioGenerationSchema> {
  const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T[]): T[] => {
    const got = Array.isArray(v) ? [...new Set(v.filter((x): x is T => allowed.includes(x as T)))] : [];
    return got.length ? got : fallback;
  };
  let raw: { music?: unknown; sfx?: unknown; with_recording?: unknown } = {};
  try { raw = (JSON.parse(settings || "{}") as { audioGeneration?: typeof raw }).audioGeneration ?? {}; } catch { /* defaults */ }
  return {
    music: pick(raw.music, Object.keys(MUSIC_SCHEMES) as MusicScheme[], ["melody"]),
    sfx: pick(raw.sfx, Object.keys(SFX_SCHEMES) as SfxScheme[], ["realistic"]),
    with_recording: raw.with_recording !== false,
  };
}
function audioDoc(row: Row): AudioDoc | null {
  try { const d = JSON.parse(row.document) as AudioDoc; return d.kind === "audio" ? d : null; }
  catch { return null; }
}
function checkAudioDocument(document: string): AudioDoc {
  let d: AudioDoc;
  try { d = JSON.parse(document) as AudioDoc; } catch { throw new Error("Audio edit state is not valid JSON"); }
  if (d.kind !== "audio") throw new Error("audio document kind must be audio");
  return d;
}
async function storeAudio(ctx: Ctx, id: number, doc: AudioDoc, base64: string, mimeType: string) {
  const key = `audios/${id}-current`;
  await ctx.blobs.put(key, base64ToBytes(base64), { contentType: mimeType });
  const db = ctx.db<typeof schema>();
  await db.delete(schema.audioFiles).where(eq(schema.audioFiles.audioId, id));
  await db.insert(schema.audioFiles).values({ audioId: id, audioBase64: base64, mimeType });
  await db.update(schema.drawings).set({ document: JSON.stringify({ ...doc, audioBlobKey: key }) })
    .where(eq(schema.drawings.id, id));
}
const audioSummarySchema = z.object({
  id: z.number(), title: z.string(), origin: z.enum(["user", "sunny"]),
  source_id: z.number().nullable(), favorite: z.boolean(), note: z.string().nullable(),
  document: z.string(), url: z.string().nullable(), created_at: z.string(), updated_at: z.string(),
});
async function audioSummary(ctx: Ctx, row: Row) {
  const key = audioDoc(row)?.audioBlobKey;
  return {
    id: row.id, title: row.title, origin: row.origin, source_id: row.sourceId,
    favorite: row.favorite, note: row.note, document: row.document,
    url: key ? await blobUrl(ctx, key) : null,
    created_at: row.createdAt.toISOString(), updated_at: row.updatedAt.toISOString(),
  };
}

/** Voice pack: a voice extracted once from a picked sound and kept as its
 *  own file in the Voice subfolder under Assets's Audio default folder
 *  (permanent), independent of the file it came from — the original
 *  recording can be deleted and the pack still reads text, picked
 *  straight from the pack list with no re-extraction. Making one is
 *  quick: the browser picks the clearest stretch of speech, cleans it
 *  to 24kHz mono and measures it in seconds, no model training; what
 *  takes time is each synthesis on the cloud machine. Honest contents:
 *  zero-shot voice models work from a short reference clip (or an
 *  embedding tied to one specific model, which would be useless to
 *  every other tool), so the pack seals that cleaned clip — bytes in
 *  audio_files under the pack's own id, `audioBlobKey` named as in an
 *  audio doc so copying a pack in Assets copies its voice too — plus
 *  the measured features, the words spoken in the clip when the user
 *  wrote them, and when consent was ticked (own or family voice only,
 *  never impersonation). `sourceTitle` is words only, no pointer, so
 *  deleting the original can never break the pack. */
type VoicePackFeatures = {
  pitchMedianHz: number | null; pitchLowHz: number | null; pitchHighHz: number | null;
  speechRatio: number; speechSeconds: number; rmsDb: number;
};
type VoicePackDoc = {
  kind: "voicepack"; duration: number; sampleRate: number; audioBlobKey?: string;
  sourceTitle: string; referenceText: string; consentAt: string;
  features: VoicePackFeatures;
};
function voicePackDoc(row: Row): VoicePackDoc | null {
  try { const d = JSON.parse(row.document) as VoicePackDoc; return d.kind === "voicepack" ? d : null; }
  catch { return null; }
}
const voicePackFeaturesSchema = z.object({
  pitchMedianHz: z.number().min(30).max(1000).nullable(),
  pitchLowHz: z.number().min(30).max(1000).nullable(),
  pitchHighHz: z.number().min(30).max(1000).nullable(),
  speechRatio: z.number().min(0).max(1),
  speechSeconds: z.number().min(0).max(31),
  rmsDb: z.number().min(-90).max(0),
});
const voicePackSummarySchema = z.object({
  id: z.number(), name: z.string(), source_title: z.string(),
  duration: z.number(), sample_rate: z.number(), reference_text: z.string(),
  consent_at: z.string(), features: voicePackFeaturesSchema,
  reference_url: z.string().nullable(), folder_id: z.number().nullable(),
  favorite: z.boolean(), created_at: z.string(), updated_at: z.string(),
});
async function voicePackSummary(ctx: Ctx, row: Row) {
  const d = voicePackDoc(row);
  return {
    id: row.id, name: row.title, source_title: d?.sourceTitle ?? "",
    duration: d?.duration ?? 0, sample_rate: d?.sampleRate ?? 0,
    reference_text: d?.referenceText ?? "", consent_at: d?.consentAt ?? "",
    features: d?.features ?? {
      pitchMedianHz: null, pitchLowHz: null, pitchHighHz: null,
      speechRatio: 0, speechSeconds: 0, rmsDb: -90,
    },
    reference_url: d?.audioBlobKey ? await blobUrl(ctx, d.audioBlobKey) : null,
    folder_id: row.folderId, favorite: row.favorite,
    created_at: row.createdAt.toISOString(), updated_at: row.updatedAt.toISOString(),
  };
}
/** The pack picked in Audio, remembered in the shared board settings so
 *  every device sees the same voice selected and opening a pack from
 *  Assets lands on it. */
function selectedVoicePackId(settings: string): number | null {
  try {
    const v = (JSON.parse(settings || "{}") as { voicePackId?: unknown }).voicePackId;
    return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
  } catch { return null; }
}

const folderSchema = z.object({
  id: z.number(),
  name: z.string(),
  parent_id: z.number().nullable(),
  kind: z.enum(["project", "temp", "default"]),
  area: z.string().nullable(),
  retention_days: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});
function folderSummary(row: FolderRow) {
  return {
    id: row.id,
    name: row.name,
    parent_id: row.parentId,
    kind: row.kind,
    area: row.area,
    retention_days: row.retentionDays,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

// ---- Multiple devices: one cloud content copy, each with its own tab and view, one currently controlled  ----
// The content is one cloud board: board_state points at the open work of
// each kind, and every screen heartbeat carries those pointers back so a
// screen that is behind fetches the newer document (never its tab, its
// pan/zoom or its 3D camera — those are the screen's own). The device
// list is only about screens: which are open, where each is looking, and
// which one Muse is discussing / landing new versions on.
type DeviceRow = typeof schema.boardDevices.$inferSelect;
// A heartbeat every two seconds while the board is open; a hidden tab is
// throttled to about one a minute, so the window covers that too. Past it
// the screen leaves the online list by itself (its row stays, so its name
// and its own view are there when it comes back).
const DEVICE_ONLINE_MS = 90_000;
const VOICE_FRESH_MS = 12 * 3_600_000;
// Tab, display area and camera are temporary parameters of opening the
// board on that screen, nothing to do with the 2D/3D/photo content: a day
// offline and they are cleared (the device's name stays so it is still
// recognised), and a screen gone for a season is dropped altogether.
const DEVICE_PARAMS_TTL_MS = 24 * 3_600_000;
const DEVICE_ROW_TTL_MS = 90 * 24 * 3_600_000;
const DEVICE_GUIDANCE =
  "Default rule: a manually selected controlled device wins; otherwise the default is the device with both voice chat and TalkCanvas open. " +
  "The board page cannot see where Muse voice chat is, so when Muse knows the current voice-chat device, identify the same online device by name/type/screen and call setVoiceChatDevice; if unclear among similar devices, ask the user rather than guess. " +
  "If the speaking device has no board open, such as speaking to a phone while the board is on a computer or iPad, choose an online device as the user says and call setControlDevice; a sole online device is default. " +
  "Content is one cloud copy automatically synchronised everywhere for Sketch/Pixel 2D/Pixel 3D/3D/AI Image/photos/video/audio; device choice does not split content. It decides whose current tab guides discussion and where Muse new versions open, while other devices update without changing tabs. " +
  "devices lists online devices only, removed after about ninety seconds without heartbeat while name and view are remembered; if a manual choice goes offline, automatic rules apply temporarily and manual control returns with it, with control.manual_name naming the choice. " +
  "Each tab, Sketch/Pixel 2D pan and zoom, 3D view and bottom-left coordinate size are temporary display parameters stored per device in views, never in work or overwriting each other, expiring after a day offline except device name and never affecting 2D/3D/photo content; there is no follow mode, so never apply one view to another. " +
  "If two devices edit the same work, latest save wins and the server puts the replaced version in Undo history. " +
  "To know the user current device, TalkCanvas tab and interface, read current_interface: live temporary parameters for the selected controlled device including device name, area, English area_label, current_title, visibility, open Sketch/Pixel 2D/3D ids, its pan/zoom, 3D camera and coordinate-size views, latest heartbeat and action time, updated about every two seconds and immediately on tab change; every device has the same area/area_label/current_title/views. It is not a screenshot: fresh-read real content by area, sketch/pixel/pixel3d/three with getLatestDrawing or getDrawing id, ai getAiState, photo getCurrentPhoto, video getVideoState, audio getCurrentAudio, live listLiveFrames/getLiveFrame, gallery listDrawings/listFolders, settings devices/control here, help means Help. Read current_interface then fresh data before discussion or edits, never memory.";
const AREA_LABELS: Record<string, string> = {
  sketch: "Sketch", pixel: "Pixel 2D", pixel3d: "Pixel 3D", three: "3D", ai: "AI Image",
  photo: "Photos", video: "Video", audio: "Audio", live: "Live Video",
  gallery: "Assets", settings: "Settings", help: "Help",
};
const flatViewSchema = z.object({ scale: z.number(), x: z.number(), y: z.number() });
const deviceViewsSchema = z.object({
  sketch: flatViewSchema,
  pixel: flatViewSchema,
  camera: z.object({
    yaw: z.number(), pitch: z.number(), distance: z.number(),
    tx: z.number(), ty: z.number(), tz: z.number(),
  }),
  // Bottom-left size/coordinate readout, this screen only. Old kept views
  // have none and take the very small default.
  coordinateFontSize: z.number().int().min(8).max(18).default(10),
});
const deviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  custom_name: z.string().nullable(),
  inferred_name: z.string(),
  kind: z.enum(["phone", "tablet", "computer", "unknown"]),
  detail: z.string(),
  area: z.string(),
  area_label: z.string(),
  current_title: z.string(),
  sketch_id: z.number().nullable(),
  pixel_id: z.number().nullable(),
  three_id: z.number().nullable(),
  visible: z.boolean(),
  online: z.boolean(),
  // This screen's own display area, kept per device on the server.
  views: deviceViewsSchema.nullable(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
  last_interaction_at: z.string().nullable(),
});
const syncMetaSchema = z.object({
  id: z.number(),
  title: z.string(),
  origin: z.enum(["user", "sunny"]),
  updated_at: z.string(),
}).nullable();
const deviceControlSchema = z.object({
  server_now: z.string(),
  devices: z.array(deviceSchema),
  // The selected screen's live interface, lifted out so Muse can read
  // where the user is without searching the device list first.
  current_interface: deviceSchema.nullable(),
  control: z.object({
    device_id: z.string().nullable(),
    // manual user choice · voice same device · only_online sole online device ·
    // recent latest action when several are online and voice location is unknown · none no online device
    source: z.enum(["manual", "voice", "only_online", "recent", "none"]),
    manual_device_id: z.string().nullable(),
    manual_name: z.string().nullable(),
    manual_online: z.boolean(),
    voice_device_id: z.string().nullable(),
    voice_at: z.string().nullable(),
  }),
  // What the cloud board currently holds, so each screen can tell whether
  // its own copy is behind and fetch just the document that changed.
  sync: z.object({
    sketch: syncMetaSchema,
    pixel: syncMetaSchema,
    three: syncMetaSchema,
    retention_days: z.number(),
    // photo and Sketch link switch, one board-wide switch (off by default), so every
    // screen shows the same on/off within a heartbeat.
    photo_link: z.boolean(),
    // AI Image and Sketch one-way link switch (AI Image → Sketch only, off by default), likewise.
    ai_link: z.boolean(),
    photo_link_layer_id: z.string().nullable(),
    ai_link_layer_id: z.string().nullable(),
  }),
  guidance: z.string(),
});
function deviceViews(row: DeviceRow): z.infer<typeof deviceViewsSchema> | null {
  try {
    const parsed = deviceViewsSchema.safeParse(JSON.parse(row.viewState || "{}"));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
function deviceSummary(row: DeviceRow, now: number) {
  return {
    id: row.id,
    name: row.customName?.trim() || row.inferredName,
    custom_name: row.customName,
    inferred_name: row.inferredName,
    kind: row.kind,
    detail: row.detail,
    area: row.area,
    area_label: AREA_LABELS[row.area] ?? row.area,
    current_title: row.currentTitle,
    sketch_id: row.sketchId,
    pixel_id: row.pixelId,
    three_id: row.threeId,
    visible: row.visible,
    online: now - row.lastSeenAt.getTime() <= DEVICE_ONLINE_MS,
    views: deviceViews(row),
    first_seen_at: row.firstSeenAt.toISOString(),
    last_seen_at: row.lastSeenAt.toISOString(),
    last_interaction_at: row.lastInteractionAt ? row.lastInteractionAt.toISOString() : null,
  };
}
async function deviceControlState(ctx: Ctx): Promise<z.infer<typeof deviceControlSchema>> {
  const db = ctx.db<typeof schema>();
  const board = await ensureBoard(ctx);
  const now = Date.now();
  await db.update(schema.boardDevices)
    .set({ viewState: "{}", area: "sketch", currentTitle: "", sketchId: null, pixelId: null, threeId: null, visible: false, lastInteractionAt: null })
    .where(and(lt(schema.boardDevices.lastSeenAt, new Date(now - DEVICE_PARAMS_TTL_MS)), ne(schema.boardDevices.viewState, "{}")));
  await db.delete(schema.boardDevices)
    .where(lt(schema.boardDevices.lastSeenAt, new Date(now - DEVICE_ROW_TTL_MS)));
  const rows = await db.select().from(schema.boardDevices).orderBy(desc(schema.boardDevices.lastSeenAt)).limit(24);
  const all = rows.map((r) => deviceSummary(r, now));
  // A device is one open client, not a device type: two phones (or two
  // computers, or two browsers on one machine) are two rows with their
  // own temporary parameters, numbered in the order they first appeared
  // so the list can tell Android phone 1 from Android phone 2. A name the
  // user gave one screen is left alone unless it collides too.
  const byName = new Map<string, typeof all>();
  all.forEach((d) => byName.set(d.name, [...(byName.get(d.name) ?? []), d]));
  byName.forEach((same) => {
    if (same.length < 2) return;
    [...same]
      .sort((a, b) => a.first_seen_at.localeCompare(b.first_seen_at) || a.id.localeCompare(b.id))
      .forEach((d, i) => { d.name = `${d.name} ${i + 1}`; });
  });
  // The list is the online list: a screen that stopped heartbeating
  // leaves it by itself instead of lingering as a grey maybe.
  const online = all.filter((d) => d.online);
  const manual = all.find((d) => d.id === board.controlDeviceId) ?? null;
  const voiceFresh = board.voiceDeviceAt != null && now - board.voiceDeviceAt.getTime() <= VOICE_FRESH_MS;
  const voice = voiceFresh ? all.find((d) => d.id === board.voiceDeviceId) ?? null : null;
  // Latest action only breaks the tie when nobody has said where the voice chat
  // is; the guidance tells Muse to mark the voice device instead of
  // trusting this guess when it knows better.
  const recent = [...online].sort((a, b) =>
    Number(b.visible) - Number(a.visible)
    || (b.last_interaction_at ?? "").localeCompare(a.last_interaction_at ?? "")
    || b.last_seen_at.localeCompare(a.last_seen_at))[0] ?? null;
  // A hand-picked screen that went offline does not leave Muse talking
  // to nobody: the automatic rule takes over until it comes back, and the
  // hand-picked choice itself is kept, not erased.
  const chosen = manual?.online
    ? { id: manual.id, source: "manual" as const }
    : voice?.online
      ? { id: voice.id, source: "voice" as const }
      : online.length === 1 && online[0]
        ? { id: online[0].id, source: "only_online" as const }
        : recent
          ? { id: recent.id, source: "recent" as const }
          : { id: null, source: "none" as const };
  const meta = async (id: number | null, kind: Mode) => {
    const row = await drawingById(ctx, id);
    return row && !row.trashedAt && modeOf(row.document) === kind
      ? { id: row.id, title: row.title, origin: row.origin, updated_at: row.updatedAt.toISOString() }
      : null;
  };
  return {
    server_now: new Date(now).toISOString(),
    devices: online,
    current_interface: online.find((d) => d.id === chosen.id) ?? null,
    control: {
      device_id: chosen.id,
      source: chosen.source,
      manual_device_id: manual?.id ?? null,
      manual_name: manual?.name ?? null,
      manual_online: manual?.online ?? false,
      voice_device_id: voice?.id ?? null,
      voice_at: voice && board.voiceDeviceAt ? board.voiceDeviceAt.toISOString() : null,
    },
    sync: {
      sketch: await meta(board.sketchId, "sketch"),
      pixel: await meta(board.pixelId, "pixel"),
      three: await meta(board.threeId, "three"),
      retention_days: board.retentionDays,
      photo_link: board.photoLink,
      ai_link: board.aiLink,
      photo_link_layer_id: board.photoLinkLayerId,
      ai_link_layer_id: board.aiLinkLayerId,
    },
    guidance: DEVICE_GUIDANCE,
  };
}
async function deviceById(ctx: Ctx, id: string): Promise<DeviceRow | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.boardDevices).where(eq(schema.boardDevices.id, id)).limit(1);
  return row ?? null;
}

/** Two screens editing the same work at once: the latest save wins, but
 *  the version it landed on top of is never lost — when the saving screen
 *  says which cloud version it started from and the row has moved since,
 *  the overwritten document goes into the undo history and back to the
 *  saving screen, so one Undo shows the other screen's version. */
async function rescueOverwritten(ctx: Ctx, existing: Row, baseUpdatedAt: string | null | undefined, incoming: string): Promise<string | null> {
  if (!baseUpdatedAt || existing.updatedAt.toISOString() === baseUpdatedAt || existing.document === incoming) return null;
  const history = await undoHistoryOf(ctx, existing.id);
  if (history.past[history.past.length - 1] !== existing.document) {
    await storeUndoHistory(ctx, existing.id, trimHistory([...history.past, existing.document], history.future));
  }
  return existing.document;
}

/** Image works a sketch document needs in order to render whole. */
function sketchImageIds(document: string): number[] {
  try {
    const doc = JSON.parse(document) as {
      kind?: string;
      background?: { drawingId?: unknown } | null;
      layers?: { image?: { drawingId?: unknown } | null }[];
    };
    if (doc.kind !== "sketch") return [];
    return [doc.background?.drawingId, ...(doc.layers ?? []).map((l) => l.image?.drawingId)]
      .filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0);
  } catch {
    return [];
  }
}

function storedDocumentList(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/**
 * What “clear trash” may really remove. The system Temporary folder holds more
 * than work the user already deleted: new work starts there too, including
 * what is open right now, and a sketch kept in a project folder may still
 * point at an original picture sitting in temp. Emptying it therefore
 * permanently removes every confirmed temp work — deleted or not,
 * favourite or not — except work currently open/in use/being processed
 * and pictures still needed by a work that will remain (its undo history
 * included). That keeps the one-tap cleanup from blanking a canvas or
 * leaving a retained sketch with a hole in it.
 */
async function tempFolderEmptyPlan(ctx: Ctx) {
  const board = await ensureBoard(ctx);
  const temp = await ensureTempFolder(ctx);
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.drawings);
  const historyRows = await db.select().from(schema.undoHistories);
  const devices = await db.select().from(schema.boardDevices);
  const rowMap = new Map(rows.map((row) => [row.id, row]));
  const tempRows = rows.filter((row) => row.folderId === temp.id);
  const inUse = new Set<number>();
  const addInUse = (id: number | null | undefined, allowTrashed = false) => {
    if (id == null) return;
    const row = rowMap.get(id);
    if (row && (allowTrashed || !row.trashedAt)) inUse.add(id);
  };

  [
    board.sketchId, board.pixelId, board.threeId, board.aiImageId,
    board.videoSourceId, board.pendingSourceId,
  ].forEach((id) => addInUse(id));
  // Photos/Audio show the newest work when their pointer is empty or stale,
  // so that fallback is just as much "currently open" as a stored pointer.
  const newest = (matches: (row: Row) => boolean) => rows
    .filter((row) => !row.trashedAt && matches(row))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id - a.id)[0];
  const pointedPhoto = board.photoId == null ? undefined : rowMap.get(board.photoId);
  addInUse(pointedPhoto && !pointedPhoto.trashedAt && photoDoc(pointedPhoto)
    ? pointedPhoto.id
    : newest((row) => !!photoDoc(row))?.id);
  const pointedAudio = board.audioId == null ? undefined : rowMap.get(board.audioId);
  addInUse(pointedAudio && !pointedAudio.trashedAt && audioDoc(pointedAudio)
    ? pointedAudio.id
    : newest((row) => !!audioDoc(row))?.id);
  const now = Date.now();
  devices
    .filter((device) => now - device.lastSeenAt.getTime() <= DEVICE_ONLINE_MS)
    .forEach((device) => [device.sketchId, device.pixelId, device.threeId].forEach((id) => addInUse(id)));
  rows.forEach((row) => {
    if (
      videoDoc(row)?.status === "pending"
      || photoDoc(row)?.sunnyStatus === "pending"
      || audioDoc(row)?.sunnyStatus === "pending"
    ) addInUse(row.id, true);
  });

  const histories = new Map(historyRows.map((history) => [history.drawingId, history]));
  const remaining = new Set(rows.filter((row) => row.folderId !== temp.id || inUse.has(row.id)).map((row) => row.id));
  const referenced = new Set<number>();
  const queue = [...remaining];
  const visited = new Set<number>();
  while (queue.length) {
    const id = queue.shift();
    if (id == null || visited.has(id)) continue;
    visited.add(id);
    const row = rowMap.get(id);
    if (!row) continue;
    const history = histories.get(id);
    const documents = [
      row.document,
      ...(history ? [...storedDocumentList(history.past), ...storedDocumentList(history.future)] : []),
    ];
    documents.flatMap(sketchImageIds).forEach((imageId) => {
      if (!rowMap.has(imageId) || remaining.has(imageId)) return;
      remaining.add(imageId);
      referenced.add(imageId);
      queue.push(imageId);
    });
  }

  const [sources, photoBytes, audioBytes, blobs] = await Promise.all([
    db.select().from(schema.videoSourceImages),
    db.select().from(schema.photoImages),
    db.select().from(schema.audioFiles),
    ctx.blobs.list(),
  ]);
  const sourceBytes = new Map(sources.map((row) => [row.videoId, row.imageBase64.length]));
  const photoByteCounts = new Map(photoBytes.map((row) => [row.photoId, row.imageBase64.length]));
  const audioByteCounts = new Map(audioBytes.map((row) => [row.audioId, row.audioBase64.length]));
  const historyByteCounts = new Map(historyRows.map((row) => [row.drawingId, row.past.length + row.future.length]));
  const blobSizes = new Map(blobs.map((blob) => [blob.key, blob.sizeBytes]));
  const ownBytes = new Map<number, number>();
  const blobUsers = new Map<string, Set<number>>();
  rows.forEach((row) => {
    ownBytes.set(row.id,
      row.document.length
      + (sourceBytes.get(row.id) ?? 0)
      + (photoByteCounts.get(row.id) ?? 0)
      + (audioByteCounts.get(row.id) ?? 0)
      + (historyByteCounts.get(row.id) ?? 0));
    const keys = [...new Set([
      row.imageBlobKey,
      videoDoc(row)?.videoBlobKey,
      audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey,
    ].filter((key): key is string => !!key))];
    keys.forEach((key) => {
      const users = blobUsers.get(key) ?? new Set<number>();
      users.add(row.id);
      blobUsers.set(key, users);
    });
  });
  const bytesFor = (ids: number[]) => {
    const deleting = new Set(ids);
    return ids.reduce((total, id) => total + (ownBytes.get(id) ?? 0), 0)
      + [...blobUsers.entries()]
        .filter(([, users]) => [...users].every((id) => deleting.has(id)))
        .reduce((total, [key]) => total + (blobSizes.get(key) ?? 0), 0);
  };

  const eligible = tempRows.filter((row) => !remaining.has(row.id));
  return {
    tempRows,
    eligible,
    keptOpen: tempRows.filter((row) => inUse.has(row.id)),
    keptReferenced: tempRows.filter((row) => referenced.has(row.id) && !inUse.has(row.id)),
    bytesFor,
  };
}

// ---- Assets copy/move (ticked work and whole folders) ----
// One planning rule for both: the destination is looked at first, every
// same-name clash comes back as a conflict for the interface to ask about
// one by one (replace this one / do not replace, with a tick for "do the same for later duplicates
// "), and only then does anything move. Replacing never destroys the
// old work: it goes into the Temporary folder bin marked deleted, so it can be
// fetched back inside the retention (7 days by default). A name is the
// work's title (its filename), whatever its type; work already in the
// bin does not count as a clash. Copying into the folder something
// already sits in makes a “copy”; moving there is a no-op.
type TransferOp = "copy" | "move";
const nameKey = (title: string) => title.trim().toLowerCase();

function copyName(title: string, taken: Map<string, number>): string {
  for (let n = 1; ; n++) {
    const next = n === 1 ? `${title} copy` : `${title} copy ${n}`;
    if (!taken.has(nameKey(next))) return next;
  }
}

type TransferItem = {
  id: number; title: string; target_title: string;
  status: "ready" | "conflict" | "skip"; conflict_count: number; reason: string;
};

async function planTransfer(
  ctx: Ctx, op: TransferOp, ids: number[], folderId: number | null,
): Promise<TransferItem[]> {
  const db = ctx.db<typeof schema>();
  const light = await db.select({
    id: schema.drawings.id, title: schema.drawings.title,
    folderId: schema.drawings.folderId, trashedAt: schema.drawings.trashedAt,
  }).from(schema.drawings);
  // Names already in the destination, then names this batch itself will
  // put there — two checked works with one name clash with each other too,
  // and the user is asked about the second one just the same.
  const taken = new Map<string, number>();
  light.filter((r) => r.folderId === folderId && !r.trashedAt)
    .forEach((r) => taken.set(nameKey(r.title), (taken.get(nameKey(r.title)) ?? 0) + 1));
  const items: TransferItem[] = [];
  for (const id of [...new Set(ids)]) {
    const row = await drawingById(ctx, id);
    if (!row) {
      items.push({ id, title: "", target_title: "", status: "skip", conflict_count: 0, reason: "Not found" });
      continue;
    }
    const base = { id, title: row.title, target_title: row.title, conflict_count: 0, reason: "" };
    if (op === "copy" && videoDoc(row)?.status === "pending") {
      items.push({ ...base, status: "skip", reason: "Still generating; copy after it finishes" });
      continue;
    }
    if (row.folderId === folderId && !row.trashedAt) {
      if (op === "move") {
        items.push({ ...base, status: "skip", reason: "Already in this folder" });
      } else {
        const target = copyName(row.title, taken);
        taken.set(nameKey(target), 1);
        items.push({ ...base, target_title: target, status: "ready" });
      }
      continue;
    }
    if (row.folderId === folderId && op === "move") {
      items.push({ ...base, status: "skip", reason: "Already in this folder" });
      continue;
    }
    const count = taken.get(nameKey(row.title)) ?? 0;
    if (count > 0) {
      items.push({ ...base, status: "conflict", conflict_count: count });
    } else {
      taken.set(nameKey(row.title), 1);
      items.push({ ...base, status: "ready" });
    }
  }
  return items;
}

/** The bytes of a blob, copied to the new work's own key so editing one
 *  can never change the other. If the store will not hand the bytes back,
 *  the key is shared instead and deleteRow keeps it until the last row
 *  using it goes. */
async function copyBlob(ctx: Ctx, key: string, newKey: string): Promise<string> {
  try {
    const r = await fetch(await ctx.blobs.getUrl(key));
    if (!r.ok) return key;
    const bytes = await r.arrayBuffer();
    if (!bytes.byteLength) return key;
    const head = await ctx.blobs.head(key).catch(() => null);
    await ctx.blobs.put(newKey, bytes, {
      contentType: head?.contentType || r.headers.get("content-type") || "application/octet-stream",
    });
    return newKey;
  } catch {
    return key;
  }
}

/** A whole independent copy of one work: document, picture/video/audio
 *  bytes, the photo/audio bytes kept in the database, a video's source
 *  picture, tags, note, favourite mark and undo history. The copy is
 *  ordinary work in the destination (never a draft, never in the bin,
 *  no source pointer a later video rotation could prune it by); a sketch
 *  still points at the same Background originals, which the board already
 *  freezes before an in-place photo edit. */
async function copyDrawingRow(
  ctx: Ctx, row: Row, folderId: number | null, title: string,
): Promise<number> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const [inserted] = await db.insert(schema.drawings).values({
    title, document: row.document, origin: row.origin, sourceId: null,
    isDraft: false, note: row.note, favorite: row.favorite,
    folderId, tags: row.tags, trashedAt: null, sentAt: null,
    createdAt: now, updatedAt: now,
  }).returning({ id: schema.drawings.id });
  if (!inserted) throw new Error(`“${row.title}” could not be copied. Try again.`);
  const id = inserted.id;
  const [photo] = await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, row.id)).limit(1);
  const [audio] = await db.select().from(schema.audioFiles).where(eq(schema.audioFiles.audioId, row.id)).limit(1);
  const [videoSource] = await db.select().from(schema.videoSourceImages).where(eq(schema.videoSourceImages.videoId, row.id)).limit(1);
  const [history] = await db.select().from(schema.undoHistories).where(eq(schema.undoHistories.drawingId, row.id)).limit(1);
  if (videoSource) {
    await db.insert(schema.videoSourceImages)
      .values({ videoId: id, imageBase64: videoSource.imageBase64, mimeType: videoSource.mimeType });
  }
  if (history) {
    await db.insert(schema.undoHistories)
      .values({ drawingId: id, past: history.past, future: history.future, updatedAt: now });
  }
  let doc: Record<string, unknown> | null = null;
  try { doc = JSON.parse(row.document) as Record<string, unknown>; } catch { doc = null; }
  let docChanged = false;
  if (doc?.sunnyStatus === "pending") { doc.sunnyStatus = "idle"; docChanged = true; }
  const videoKey = videoDoc(row)?.videoBlobKey;
  if (doc && videoKey) {
    const ext = videoKey.split(".").pop();
    doc.videoBlobKey = await copyBlob(ctx, videoKey, `videos/${id}.${ext && ext.length <= 5 ? ext : "mp4"}`);
    docChanged = true;
  }
  if (audio) {
    const audioDocument = (doc ?? { kind: "audio", duration: 0 }) as unknown as AudioDoc;
    await storeAudio(ctx, id, audioDocument, audio.audioBase64, audio.mimeType);
    docChanged = false;
  } else if (doc && (audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey)) {
    doc.audioBlobKey = await copyBlob(ctx, audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey ?? "", `audios/${id}-current`);
    docChanged = true;
  }
  if (docChanged && doc) {
    await db.update(schema.drawings).set({ document: JSON.stringify(doc) }).where(eq(schema.drawings.id, id));
  }
  if (photo) {
    await storePhotoImage(ctx, id, photo.imageBase64, photo.mimeType);
  } else if (row.imageBlobKey) {
    const canvas = ["sketch", "pixel", "three"].includes(modeOf(row.document));
    const key = await copyBlob(ctx, row.imageBlobKey, canvas ? `drawings/${id}.png` : `copies/${id}-image`);
    await db.update(schema.drawings).set({ imageBlobKey: key }).where(eq(schema.drawings.id, id));
  }
  return id;
}

/** Put every same-name work in the destination into the bin, ready for
 *  the one replacing it. Looked up at the moment of replacing, so a work
 *  this same batch just put there is replaced just the same. */
async function trashSameName(
  ctx: Ctx, folderId: number | null, title: string, exceptId: number,
): Promise<number[]> {
  const rows = await ctx.db<typeof schema>().select().from(schema.drawings);
  const replaced: number[] = [];
  for (const row of rows) {
    if (row.folderId !== folderId || row.trashedAt || row.id === exceptId) continue;
    if (nameKey(row.title) !== nameKey(title)) continue;
    if (await trashRow(ctx, row)) replaced.push(row.id);
  }
  return replaced;
}

async function folderTree(ctx: Ctx, id: number): Promise<FolderRow[]> {
  const folders = await allFolders(ctx);
  const root = folders.find((f) => f.id === id);
  if (!root) return [];
  const out = [root];
  for (let i = 0; i < out.length; i++) {
    folders.filter((f) => f.parentId === out[i]?.id).forEach((f) => out.push(f));
  }
  return out;
}

type FolderConflict = { id: number; title: string; conflict_count: number; where: string };
type FolderTransferPlan = {
  status: "ready" | "conflict" | "skip"; title: string; target_title: string;
  reason: string; work_count: number; folder_count: number;
  merge: boolean; conflicts: FolderConflict[];
};

/** Which existing folder each source folder merges into: a same-name
 *  folder already under the destination takes the contents in, and
 *  same-name subfolders under it merge the same way, all the way down.
 *  The Temporary folder never takes folders, so a clash with it is no match. */
async function folderMergeMatches(
  ctx: Ctx, folder: FolderRow, parentId: number | null, tree: FolderRow[],
): Promise<Map<number, FolderRow>> {
  const folders = await allFolders(ctx);
  const matched = new Map<number, FolderRow>();
  const top = folders.find(
    (f) => f.parentId === parentId && f.kind !== "temp" && f.id !== folder.id
      && nameKey(f.name) === nameKey(folder.name),
  );
  if (!top) return matched;
  matched.set(folder.id, top);
  for (const old of tree) {
    const target = matched.get(old.id);
    if (!target) continue;
    tree.filter((f) => f.parentId === old.id).forEach((child) => {
      const same = folders.find(
        (f) => f.parentId === target.id && nameKey(f.name) === nameKey(child.name),
      );
      if (same) matched.set(child.id, same);
    });
  }
  return matched;
}

async function planFolderTransfer(
  ctx: Ctx, op: TransferOp, folderId: number, parentId: number | null,
): Promise<FolderTransferPlan> {
  const folder = await folderById(ctx, folderId);
  const empty = { title: "", target_title: "", work_count: 0, folder_count: 0, merge: false, conflicts: [] as FolderConflict[] };
  if (!folder) return { ...empty, status: "skip", reason: "This folder was not found" };
  const tree = await folderTree(ctx, folderId);
  const treeIds = new Set(tree.map((f) => f.id));
  const rows = await ctx.db<typeof schema>().select({
    id: schema.drawings.id, title: schema.drawings.title,
    folderId: schema.drawings.folderId, trashedAt: schema.drawings.trashedAt,
  }).from(schema.drawings);
  const base = {
    title: folder.name, target_title: folder.name, reason: "",
    work_count: rows.filter((r) => r.folderId != null && treeIds.has(r.folderId) && !r.trashedAt).length,
    folder_count: tree.length, merge: false, conflicts: [] as FolderConflict[],
  };
  if (op === "move" && folder.kind !== "project") {
    return { ...base, status: "skip", reason: folder.kind === "temp" ? "Temporary folder is a system folder and cannot move" : "Default folders match tab areas and cannot move" };
  }
  if (parentId != null) {
    const parent = await folderById(ctx, parentId);
    if (!parent) return { ...base, status: "skip", reason: "Destination folder was not found" };
    if (parent.kind === "temp") return { ...base, status: "skip", reason: "Folders do not go in the Temporary folder" };
    if (treeIds.has(parentId)) return { ...base, status: "skip", reason: "Cannot put it inside itself or its subfolder" };
  }
  const siblings = (await allFolders(ctx)).filter((f) => f.parentId === parentId);
  const taken = new Map<string, number>();
  siblings.forEach((f) => taken.set(nameKey(f.name), (taken.get(nameKey(f.name)) ?? 0) + 1));
  if (folder.parentId === parentId) {
    if (op === "move") return { ...base, status: "skip", reason: "Already here" };
    return { ...base, status: "ready", target_title: copyName(folder.name, taken) };
  }
  const matched = await folderMergeMatches(ctx, folder, parentId, tree);
  if (!matched.size) {
    // Only the Temporary folder can still be in the way; it takes no folders,
    // so the folder lands beside it as a copy.
    return taken.has(nameKey(folder.name))
      ? { ...base, status: "ready", target_title: copyName(folder.name, taken) }
      : { ...base, status: "ready" };
  }
  // A same-name folder is already there: the contents merge into it,
  // and every file whose name is taken in the folder it lands in is
  // asked about one by one, exactly like checked works.
  const conflicts: FolderConflict[] = [];
  for (const old of tree) {
    const target = matched.get(old.id);
    if (!target) continue;
    const names = new Map<string, number>();
    rows.filter((r) => r.folderId === target.id && !r.trashedAt)
      .forEach((r) => names.set(nameKey(r.title), (names.get(nameKey(r.title)) ?? 0) + 1));
    rows.filter((r) => r.folderId === old.id && !r.trashedAt).forEach((r) => {
      const count = names.get(nameKey(r.title)) ?? 0;
      if (count > 0) conflicts.push({ id: r.id, title: r.title, conflict_count: count, where: target.name });
    });
  }
  return { ...base, status: conflicts.length ? "conflict" : "ready", merge: true, conflicts };
}

/** Remove a folder tree the user replaced or deleted with its contents:
 *  every work in it goes into the Temporary folder bin (fetchable back inside
 *  the retention), then the folders themselves go. */
async function removeFolderTree(ctx: Ctx, id: number): Promise<number[]> {
  const db = ctx.db<typeof schema>();
  const tree = await folderTree(ctx, id);
  const treeIds = new Set(tree.map((f) => f.id));
  const rows = await db.select().from(schema.drawings);
  const trashed: number[] = [];
  for (const row of rows) {
    if (row.folderId == null || !treeIds.has(row.folderId)) continue;
    if (await trashRow(ctx, row)) trashed.push(row.id);
  }
  for (const folder of [...tree].reverse()) {
    await db.delete(schema.folders).where(eq(schema.folders.id, folder.id));
  }
  return trashed;
}

/** The original a compact write-back builds on, checked to be the same
 *  kind of work so a wrong id fails loudly instead of filing the new
 *  version in some other work's folder. */
async function compactSource(ctx: Ctx, sourceId: number | null | undefined, kind: Mode, label: string): Promise<Row | null> {
  if (sourceId == null) return null;
  const row = await drawingById(ctx, sourceId);
  if (!row) throw new Error(`sourceId ${sourceId} points at an original that was not found; omit sourceId for a brand-new work, which goes into the Temporary folder`);
  if (modeOf(row.document) !== kind) {
    throw new Error(`sourceId ${sourceId} is not a ${label} work (it is ${modeOf(row.document)}); pass the id of a ${label} original, or omit sourceId to start a new one`);
  }
  return row;
}

/** A compact write-back saves exactly like savePolishedDrawing: a new
 *  Muse version, the original untouched, in the original's folder (the
 *  Temporary folder when there is no original), synced to every device and
 *  opened on the control device in its own tab. */
async function saveCompactVersion(
  ctx: Ctx,
  args: { title: string; source: Row | null; document: string; note: string; mode: Mode },
): Promise<number> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const [inserted] = await db
    .insert(schema.drawings)
    .values({
      title: args.title,
      document: args.document,
      origin: "sunny",
      sourceId: args.source?.id ?? null,
      ...(await placeForNewWork(ctx, args.source)),
      note: args.note,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.drawings.id });
  if (!inserted) throw new Error("The write-back failed; please try again");
  await rememberOpen(ctx, args.mode, inserted.id, true);
  ctx.invalidateQueries();
  return inserted.id;
}

/** The 3D scene a compact voxel/model write-back builds on: the
 *  source's own document (space, objects, lines, model, smooth, link
 *  switch all preserved unless the call replaces them), or a fresh
 *  default scene when there is no source. */
function threeBaseDoc(source: Row | null): Record<string, unknown> {
  if (source) {
    try {
      const parsed = JSON.parse(source.document) as Record<string, unknown>;
      if (parsed.kind === "three") return parsed;
    } catch { /* fall through to a fresh scene */ }
  }
  return {
    kind: "three", space: { width: 32, depth: 32, height: 32 },
    voxels: [], objects: [], lines: [], view: "voxel",
    model: null, smooth: null, syncViews: true, syncPending: null, voxelsFromModel: false,
  };
}

export const Actions = {
  getBoardState: defineAction({
    description: "Get current board state: the open Sketch, pixel drawing and 3D work including autosaved drafts, plus current mode; used to restore TalkCanvas.",
    request: z.object({}),
    response: z.object({
      active_mode: z.enum(["sketch", "pixel", "three"]),
      sketch: fullDrawingSchema.nullable(),
      pixel: fullDrawingSchema.nullable(),
      three: fullDrawingSchema.nullable(),
      pending: z.object({ source_id: z.number(), since: z.string() }).nullable(),
      settings: z.string(),
      retention_days: z.number(),
      photo_link: z.boolean(),
      ai_link: z.boolean(),
      photo_link_layer_id: z.string().nullable(),
      ai_link_layer_id: z.string().nullable(),
      // Server-kept undo/redo stacks for the three open documents, so
      // Undo works after a reload exactly as it did before it.
      histories: z.object({ sketch: undoHistorySchema, pixel: undoHistorySchema, three: undoHistorySchema }),
    }),
    async handler(ctx) {
      let state = await boardRow(ctx);
      if (!state) {
        // First run after the autosave upgrade: adopt the newest user drawing
        // of each kind so nothing that was already saved looks lost.
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select()
          .from(schema.drawings)
          .where(eq(schema.drawings.origin, "user"))
          .orderBy(desc(schema.drawings.updatedAt))
          .limit(250);
        const sketch = rows.find((r) => !r.trashedAt && modeOf(r.document) === "sketch");
        const pixel = rows.find((r) => !r.trashedAt && modeOf(r.document) === "pixel");
        const three = rows.find((r) => !r.trashedAt && modeOf(r.document) === "three");
        const newestMode = rows[0] ? modeOf(rows[0].document) : "sketch";
        state = await ensureBoard(ctx, newestMode === "pixel" || newestMode === "three" ? newestMode : "sketch");
        if (sketch || pixel || three) {
          await patchBoard(ctx, { sketchId: sketch?.id ?? null, pixelId: pixel?.id ?? null, threeId: three?.id ?? null });
          state = (await boardRow(ctx)) ?? state;
        }
      }
      const open = async (id: number | null) => {
        const row = await drawingById(ctx, id);
        return row && !row.trashedAt ? row : null;
      };
      const sketch = await open(state.sketchId);
      const pixel = await open(state.pixelId);
      const three = await open(state.threeId);
      return {
        active_mode: state.activeMode,
        sketch: sketch ? await fullDrawing(ctx, sketch) : null,
        pixel: pixel ? await fullDrawing(ctx, pixel) : null,
        three: three ? await fullDrawing(ctx, three) : null,
        pending:
          state.pendingSourceId != null && state.pendingSince
            ? { source_id: state.pendingSourceId, since: state.pendingSince.toISOString() }
            : null,
        settings: state.settings,
        retention_days: state.retentionDays,
        photo_link: state.photoLink,
        ai_link: state.aiLink,
        photo_link_layer_id: state.photoLinkLayerId,
        ai_link_layer_id: state.aiLinkLayerId,
        histories: {
          sketch: await undoHistoryOf(ctx, sketch?.id),
          pixel: await undoHistoryOf(ctx, pixel?.id),
          three: await undoHistoryOf(ctx, three?.id),
        },
      };
    },
  }),

  getUndoHistory: defineAction({
    description: "Get server-saved Undo/Redo history for a Sketch, Pixel 2D or 3D work; history follows the work through refresh and reopening.",
    request: z.object({ id: z.number().int().positive() }),
    response: undoHistorySchema,
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row || !["sketch", "pixel", "three"].includes(modeOf(row.document))) return { past: [], future: [] };
      return undoHistoryOf(ctx, args.id);
    },
  }),

  saveUndoHistory: defineAction({
    description: "Save Undo/Redo history for a Sketch, Pixel 2D or 3D work to the server shortly after each change, capped at the latest 40 steps and total size, so Undo survives refresh, reopening and chat.",
    request: z.object({
      id: z.number().int().positive(),
      past: z.array(z.string().max(4_000_000)).max(80),
      future: z.array(z.string().max(4_000_000)).max(80),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row || !["sketch", "pixel", "three"].includes(modeOf(row.document))) return { ok: false };
      await storeUndoHistory(ctx, args.id, trimHistory(args.past, args.future));
      return { ok: true };
    },
  }),

  updateBoardState: defineAction({
    description: "Remember current mode, open drawing per mode and tool settings when switching, creating, opening, changing tools, colour, symmetry, zoom, 3D view or video source, so TalkCanvas reopens in place.",
    request: z.object({
      activeMode: z.enum(["sketch", "pixel", "three"]).optional(),
      sketchId: z.number().int().positive().nullable().optional(),
      pixelId: z.number().int().positive().nullable().optional(),
      threeId: z.number().int().positive().nullable().optional(),
      clearPending: z.boolean().optional(),
      settings: z.string().max(20_000).optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      // Opening a canvas out of the Temporary folder bin fetches it back.
      for (const id of [args.sketchId, args.pixelId, args.threeId]) {
        const row = id != null ? await drawingById(ctx, id) : null;
        if (row?.trashedAt) await restoreRow(ctx, row);
      }
      await patchBoard(
        ctx,
        {
          ...(args.activeMode ? { activeMode: args.activeMode } : {}),
          ...(args.sketchId !== undefined ? { sketchId: args.sketchId } : {}),
          ...(args.pixelId !== undefined ? { pixelId: args.pixelId } : {}),
          ...(args.threeId !== undefined ? { threeId: args.threeId } : {}),
          ...(args.clearPending ? { pendingSourceId: null, pendingSince: null } : {}),
          ...(args.settings !== undefined
            ? { settings: mergedSettings((await ensureBoard(ctx)).settings, (() => { try { const v = JSON.parse(args.settings) as unknown; return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {}; } catch { return {}; } })()) }
            : {}),
        },
        args.activeMode ?? "sketch",
      );
      return { ok: true };
    },
  }),

  heartbeatBoardDevice: defineAction({
    description: "Board heartbeat every two seconds: register this device online, its tab and open work, and return all devices, controlled device and latest cloud versions so only changed work synchronises while tab and pan/zoom remain local.",
    request: z.object({
      id: z.string().trim().min(8).max(80),
      inferredName: z.string().trim().min(1).max(40),
      kind: z.enum(["phone", "tablet", "computer", "unknown"]),
      detail: z.string().max(80),
      area: z.enum(["sketch", "pixel", "pixel3d", "three", "ai", "photo", "video", "audio", "live", "gallery", "settings", "help"]),
      currentTitle: z.string().max(80),
      sketchId: z.number().int().positive().nullable(),
      pixelId: z.number().int().positive().nullable(),
      threeId: z.number().int().positive().nullable(),
      visible: z.boolean(),
      // This screen's own display area; null on a first heartbeat with no
      // local copy, so the server's kept view for this device survives.
      views: deviceViewsSchema.nullable(),
      lastInteractionAt: z.number().int().nonnegative().nullable(),
    }),
    response: deviceControlSchema,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const fields = {
        inferredName: args.inferredName,
        kind: args.kind,
        detail: args.detail,
        area: args.area,
        currentTitle: args.currentTitle,
        sketchId: args.sketchId,
        pixelId: args.pixelId,
        threeId: args.threeId,
        visible: args.visible,
        ...(args.views ? { viewState: JSON.stringify(args.views) } : {}),
        lastInteractionAt: args.lastInteractionAt ? new Date(args.lastInteractionAt) : null,
        lastSeenAt: now,
      };
      if (await deviceById(ctx, args.id)) {
        await db.update(schema.boardDevices).set(fields).where(eq(schema.boardDevices.id, args.id));
      } else {
        await db.insert(schema.boardDevices).values({ id: args.id, ...fields, firstSeenAt: now });
      }
      return deviceControlState(ctx);
    },
  }),

  getDeviceControl: defineAction({
    description: "Call before discussing or controlling TalkCanvas: list online devices in this Muse account with name, type, browser, screen, tab area/area_label, open work and local views; return current_interface for the selected device tab, interface, work, visibility, view and last action, plus control and latest cloud versions and default-rule guidance. Default control is the device with both voice chat and TalkCanvas, manual choice wins, and if the speaking device has no board choose an online computer or iPad. Content is one cloud copy synchronised everywhere; tabs and views may differ.",
    request: z.object({}),
    response: deviceControlSchema,
    async handler(ctx) {
      return deviceControlState(ctx);
    },
  }),

  setControlDevice: defineAction({
    description: "Manually choose the controlled device, one of many, using a getDeviceControl id or null for automatic voice-chat-plus-board default. Use when the user says control the computer, discuss the iPad drawing, or speak on phone and edit on computer. Content still synchronises; selection decides discussion tab and where Muse new versions open.",
    request: z.object({ deviceId: z.string().trim().min(8).max(80).nullable() }),
    response: deviceControlSchema,
    async handler(ctx, args) {
      if (args.deviceId && !(await deviceById(ctx, args.deviceId))) {
        throw new Error("This device is not listed; check online devices with getDeviceControl first");
      }
      await patchBoard(ctx, { controlDeviceId: args.deviceId });
      ctx.invalidateQueries();
      return deviceControlState(ctx);
    },
  }),

  setVoiceChatDevice: defineAction({
    description: "Mark which device currently has voice chat, using the same online device id from getDeviceControl or null to clear. The page cannot see Muse microphone location, so Muse claims it when known and automatic control uses it if TalkCanvas is open there; ask rather than guess if unclear. Settings Voice chat is on this device also uses this.",
    request: z.object({ deviceId: z.string().trim().min(8).max(80).nullable() }),
    response: deviceControlSchema,
    async handler(ctx, args) {
      if (args.deviceId && !(await deviceById(ctx, args.deviceId))) {
        throw new Error("This device is not listed; check online devices with getDeviceControl before marking it");
      }
      await patchBoard(ctx, { voiceDeviceId: args.deviceId, voiceDeviceAt: args.deviceId ? new Date() : null });
      ctx.invalidateQueries();
      return deviceControlState(ctx);
    },
  }),

  renameBoardDevice: defineAction({
    description: "Rename a device that has opened TalkCanvas, such as Redmi phone, Mac mini or iPad Pro; empty restores the recognised name, so similar devices and Muse control choices stay clear.",
    request: z.object({
      deviceId: z.string().trim().min(8).max(80),
      name: z.string().trim().max(30),
    }),
    response: deviceControlSchema,
    async handler(ctx, args) {
      if (!(await deviceById(ctx, args.deviceId))) throw new Error("This device is not listed");
      const db = ctx.db<typeof schema>();
      await db.update(schema.boardDevices)
        .set({ customName: args.name || null })
        .where(eq(schema.boardDevices.id, args.deviceId));
      ctx.invalidateQueries();
      return deviceControlState(ctx);
    },
  }),

  autosaveDrawing: defineAction({
    description: "Autosave drafts about 120ms after every stroke and board edit using compact data only, including empty canvases without old thumbnails, targeting under 1 second with retries; Muse can read latest state with getLatestDrawing and updateThumbnail follows.",
    request: z.object({
      id: z.number().int().positive().nullable(),
      mode: z.enum(["sketch", "pixel", "three"]),
      title: z.string().trim().min(1).max(80),
      document: z.string().min(2).max(4_000_000),
      pngBase64: z.string().max(8_000_000),
      // The cloud version this screen started from, so a simultaneous
      // edit from another screen is rescued into the undo history.
      baseUpdatedAt: z.string().nullable().optional(),
    }),
    response: z.object({ id: z.number(), title: z.string(), saved_at: z.string(), rescued_document: z.string().nullable() }),
    async handler(ctx, args) {
      checkEditableDocument(args.document, args.mode);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      let id = args.id;
      let existing: Row | null = null;
      if (id != null) {
        existing = await drawingById(ctx, id);
        // Editing Muse's version autosaves as the user's own copy, never over it.
        if (!existing || existing.origin === "sunny" || modeOf(existing.document) !== args.mode) id = null;
      }
      if (id == null) {
        const [inserted] = await db
          .insert(schema.drawings)
          .values({ title: args.title, document: args.document, isDraft: true, ...(await placeForNewWork(ctx, existing)), createdAt: now, updatedAt: now })
          .returning({ id: schema.drawings.id });
        if (!inserted) throw new Error("Autosave failed");
        id = inserted.id;
      }
      const rescued = existing && id === existing.id
        ? await rescueOverwritten(ctx, existing, args.baseUpdatedAt, args.document)
        : null;
      const imageBlobKey = await storePng(ctx, id, args.pngBase64);
      await db
        .update(schema.drawings)
        .set({
          title: args.title,
          document: args.document,
          isDraft: true,
          // Strokes landing on a binned work (another screen still had it
          // open) fetch it back rather than vanishing into the bin.
          trashedAt: null,
          // Cleared means cleared: never leave the old picture pointing here.
          ...(imageBlobKey ? { imageBlobKey } : isEmptyDocument(args.document) ? { imageBlobKey: null } : {}),
          updatedAt: now,
        })
        .where(eq(schema.drawings.id, id));
      await rememberOpen(ctx, args.mode, id, false);
      // No query invalidation here: autosave fires after every stroke and must
      // stay a small, fast write. Lists poll on their own. saved_at is the
      // row's own updated_at, so the saving screen can tell its own write
      // apart from another screen's when the heartbeat brings the version.
      return { id, title: args.title, saved_at: now.toISOString(), rescued_document: rescued };
    },
  }),

  updateThumbnail: defineAction({
    description: "Add a PNG thumbnail immediately after autosave, blank for an empty canvas, changing only the image and never stroke data or a newer stroke.",
    request: z.object({ id: z.number().int().positive(), pngBase64: z.string().min(100).max(8_000_000) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row) return { ok: false };
      const key = await storePng(ctx, args.id, args.pngBase64);
      if (key) {
        const db = ctx.db<typeof schema>();
        await db.update(schema.drawings).set({ imageBlobKey: key }).where(eq(schema.drawings.id, args.id));
      }
      return { ok: true };
    },
  }),

  keepInTempBeforeReset: defineAction({
    description: "After Clear and reset to default confirmation and before reset, file the current non-empty Sketch/Pixel 2D/3D whole in the system Temporary folder in Assets with title, layers/frames/scene, tags, favourite, undo history and pre-clear preview. Retention restarts then, 7 days by default before daily automatic deletion if not moved; other folder retention or permanent custom default applies and favourites are exempt. The board opens blank only after success, so old content remains independently recoverable.",
    request: z.object({
      id: z.number().int().positive(),
      mode: z.enum(["sketch", "pixel", "three"]),
      pngBase64: z.string().max(8_000_000).default(""),
    }),
    response: z.object({
      archived_id: z.number().nullable(),
      retention_days: z.number(),
      favorite: z.boolean(),
    }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row || modeOf(row.document) !== args.mode) throw new Error("Old content to keep was not found, so nothing was cleared");
      const temp = await ensureTempFolder(ctx);
      // An empty board has nothing to keep; the board only calls this for
      // real content, and a stale call must not file a blank work away.
      if (isEmptyDocument(row.document)) {
        return { archived_id: null, retention_days: temp.retentionDays, favorite: row.favorite };
      }
      const imageBlobKey = args.pngBase64.length >= 100 ? await storePng(ctx, row.id, args.pngBase64) : null;
      await ctx.db<typeof schema>().update(schema.drawings).set({
        folderId: temp.id,
        trashedAt: null,
        // Cleanup counts a folder's retention from updated_at, so the
        // seven days start at the reset — old doodles last touched weeks
        // ago must not be deleted by tonight's cleanup.
        updatedAt: new Date(),
        ...(imageBlobKey ? { imageBlobKey } : {}),
      }).where(eq(schema.drawings.id, row.id));
      ctx.invalidateQueries();
      return { archived_id: row.id, retention_days: temp.retentionDays, favorite: row.favorite };
    },
  }),

  listDrawings: defineAction({
    description: "List all Assets work newest first including autosaved drafts, type, folder, tags, favourite, size and preview; non-null trashed_at is user-deleted Temporary folder trash recoverable for 7 days by default before daily cleanup, including deleted photos Muse is asked to find.",
    request: z.object({}),
    response: z.object({
      drawings: z.array(
        z.object({
          id: z.number(),
          title: z.string(),
          mode: z.string(),
          asset_type: z.string(),
          size: z.string(),
          origin: z.enum(["user", "sunny"]),
          source_id: z.number().nullable(),
          is_draft: z.boolean(),
          favorite: z.boolean(),
          folder_id: z.number().nullable(),
          tags: z.array(z.string()),
          trashed_at: z.string().nullable(),
          note: z.string().nullable(),
          imageUrl: z.string().nullable(),
          audio_url: z.string().nullable(),
          video: videoInfoSchema.nullable(),
          sent_at: z.string().nullable(),
          created_at: z.string(),
          updated_at: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.drawings)
        .orderBy(desc(schema.drawings.updatedAt))
        .limit(650);
      return {
        drawings: await Promise.all(
          rows.map(async (row) => ({
            id: row.id,
            title: row.title,
            mode: modeOf(row.document),
            asset_type: assetTypeOf(row.document),
            size: sizeOf(row.document),
            origin: row.origin,
            source_id: row.sourceId,
            is_draft: row.isDraft,
            favorite: row.favorite,
            folder_id: row.folderId,
            tags: tagsOf(row),
            trashed_at: row.trashedAt ? row.trashedAt.toISOString() : null,
            note: row.note,
            imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
            audio_url: (audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey) ? await blobUrl(ctx, audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey ?? "") : null,
            video: await videoInfo(ctx, row),
            sent_at: row.sentAt ? row.sentAt.toISOString() : null,
            created_at: row.createdAt.toISOString(),
            updated_at: row.updatedAt.toISOString(),
          })),
        ),
      };
    },
  }),

  getDrawing: defineAction({
    description: "Get one drawing complete restorable data by id: stroke/pixel document, format guidance, title, time, mode and size, so Muse can understand and polish it.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ drawing: fullDrawingSchema.nullable() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      return { drawing: row ? await fullDrawing(ctx, row) : null };
    },
  }),

  getLatestDrawing: defineAction({
    description: "Get the latest current drawing with live autosave, drafts, Sketch layers/current layer, pixel frames/layers and 3D scene, with layer and write-back rules in format. Across devices use the controlled device tab after getDeviceControl; content is one copy. Muse calls this directly while the user draws or asks in chat, with no send button.",
    request: z.object({ onlySent: z.boolean().default(false) }),
    response: z.object({ drawing: fullDrawingSchema.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.onlySent) {
        const [row] = await db
          .select()
          .from(schema.drawings)
          .where(and(isNotNull(schema.drawings.sentAt), isNull(schema.drawings.trashedAt)))
          .orderBy(desc(schema.drawings.sentAt))
          .limit(1);
        return { drawing: row ? await fullDrawing(ctx, row) : null };
      }
      const state = await boardRow(ctx);
      if (state) {
        // Each screen keeps its own tab, so the shared activeMode is only
        // whoever switched last. The control device's tab is the one
        // being discussed; the content itself is the cloud copy either way.
        const { devices, control } = await deviceControlState(ctx);
        const area = devices.find((d) => d.id === control.device_id)?.area;
        const mode: Mode = area === "sketch" || area === "pixel"
          ? area
          : area === "pixel3d" || area === "three"
            ? "three"
            : state.activeMode;
        const row = await drawingById(ctx, mode === "sketch" ? state.sketchId : mode === "pixel" ? state.pixelId : state.threeId);
        return { drawing: row && !row.trashedAt ? await fullDrawing(ctx, row) : null };
      }
      const [row] = await db.select().from(schema.drawings).where(isNull(schema.drawings.trashedAt)).orderBy(desc(schema.drawings.updatedAt)).limit(1);
      return { drawing: row ? await fullDrawing(ctx, row) : null };
    },
  }),

  saveDrawing: defineAction({
    description: "Formally save a user drawing, new or existing without draft marking, with a PNG preview.",
    request: z.object({
      id: z.number().int().positive().nullable(),
      title: z.string().trim().min(1, "Name this drawing first").max(60),
      document: z.string().min(2).max(4_000_000),
      pngBase64: z.string().max(8_000_000),
      baseUpdatedAt: z.string().nullable().optional(),
    }),
    response: z.object({ id: z.number(), title: z.string(), saved_at: z.string(), rescued_document: z.string().nullable() }),
    async handler(ctx, args) {
      const kind = modeOf(args.document);
      if (kind === "sketch" || kind === "pixel" || kind === "three") checkEditableDocument(args.document, kind);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      let id = args.id;
      let existing: Row | null = null;
      if (id != null) {
        existing = await drawingById(ctx, id);
        // Never overwrite Muse's version in place; editing it saves a copy.
        if (!existing || existing.origin === "sunny") id = null;
      }
      if (id == null) {
        const [inserted] = await db
          .insert(schema.drawings)
          .values({ title: args.title, document: args.document, ...(await placeForNewWork(ctx, existing)), createdAt: now, updatedAt: now })
          .returning({ id: schema.drawings.id });
        if (!inserted) throw new Error("Save failed. Try again");
        id = inserted.id;
      }
      const rescued = existing && id === existing.id
        ? await rescueOverwritten(ctx, existing, args.baseUpdatedAt, args.document)
        : null;
      const imageBlobKey = await storePng(ctx, id, args.pngBase64);
      await db
        .update(schema.drawings)
        .set({
          title: args.title,
          document: args.document,
          isDraft: false,
          trashedAt: null,
          ...(imageBlobKey ? { imageBlobKey } : {}),
          updatedAt: now,
        })
        .where(eq(schema.drawings.id, id));
      const mode = modeOf(args.document);
      if (mode === "sketch" || mode === "pixel" || mode === "three") await rememberOpen(ctx, mode, id, true);
      ctx.invalidateQueries();
      return { id, title: args.title, saved_at: now.toISOString(), rescued_document: rescued };
    },
  }),


  savePolishedDrawing: defineAction({
    description: "Write a Muse chat-polished version back to TalkCanvas (for a whole new pixel picture / Sketch / block scene / parametric model prefer savePixelArtCompact / saveSketchCompact / saveVoxelSceneCompact / saveModelCompact, sending compact data in one call instead of writing the document cell by cell, point by point, block by block or mesh number by mesh number; this action suits edits that preserve frame/layer structure, Background layers or an existing mesh): sourceId is the original, the same kind of editable document is required (Sketch layers+currentLayer, preserving expanded size and layers and changing only the specified layer / Pixel current size+frames+cells / 3D current space+voxels+objects+lines), optional PNG (pngBase64). The new version stays in the original folder, the original is untouched, content synchronises to every device and opens automatically on the current control device (confirm which with getDeviceControl first) without moving other devices to another tab.",
    request: z.object({
      sourceId: z.number().int().positive().nullable().optional(),
      title: z.string().trim().min(1).max(80),
      note: z.string().trim().max(500).optional(),
      document: z.string().min(2).max(4_000_000).nullable().optional(),
      pngBase64: z.string().max(12_000_000).nullable().optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      if (!args.document && !args.pngBase64) {
        throw new Error("Revised version needs document or pngBase64");
      }
      const source = await drawingById(ctx, args.sourceId ?? null);
      const kind = source ? modeOf(source.document) : "";
      let document = args.document;
      if (source && (kind === "sketch" || kind === "pixel" || kind === "three")) {
        if (!document) throw new Error("To show on the board, provide the same editable document, not only an image");
        // A write-back that forgets the room keeps the source's room,
        // before validation: an expanded canvas or 3D space must never
        // shrink back to the default, and blocks standing in the expanded
        // part must not be refused for being outside 32×32×32.
        try {
          const next = JSON.parse(document) as Record<string, unknown>;
          const before = JSON.parse(source.document) as Record<string, unknown>;
          if (kind === "sketch") {
            const defaults: Record<string, number> = { width: 900, height: 1500, originX: 0, originY: 0 };
            Object.keys(defaults).forEach((key) => {
              if (next[key] === undefined) next[key] = before[key] ?? defaults[key];
            });
            if (Array.isArray(next.layers) && Array.isArray(before.layers)) {
              next.layers.forEach((raw) => {
                if (!raw || typeof raw !== "object") return;
                const layer = raw as { id?: unknown; image?: Record<string, unknown> | null };
                if (!layer.image || typeof layer.image !== "object") return;
                const old = (before.layers as unknown[]).find((candidate) => {
                  if (!candidate || typeof candidate !== "object") return false;
                  const c = candidate as { id?: unknown; image?: { drawingId?: unknown } | null };
                  return c.id === layer.id || (c.image && c.image.drawingId === layer.image?.drawingId);
                }) as { image?: Record<string, unknown> | null } | undefined;
                if (old?.image) {
                  ["x", "y", "width", "height"].forEach((key) => {
                    if (layer.image && layer.image[key] === undefined && old.image?.[key] !== undefined) layer.image[key] = old.image[key];
                  });
                }
              });
            }
          }
          if (kind === "three" && next.space === undefined) {
            next.space = spaceOf(before.space) ?? { width: 32, depth: 32, height: 32 };
          }
          document = JSON.stringify(next);
        } catch { /* checkEditableDocument below gives the JSON error */ }
        checkEditableDocument(document, kind);
      }
      // A 3D writeback that forgets the link fields keeps the user's switch
      // and block origin from the source, instead of silently resetting them.
      if (document && source && kind === "sketch") {
        const next = JSON.parse(document) as Record<string, unknown>;
        const before = JSON.parse(source.document) as Record<string, unknown>;
        // A layered drawing can never be flattened by a write-back that
        // forgot the layers; Muse gets a clear error and can retry.
        if (Array.isArray(before.layers) && before.layers.length && !Array.isArray(next.layers)) {
          throw new Error("Original has layers, so write-back must preserve layers and currentLayer and change only the specified layer, or current layer if unspecified, not only top-level shapes");
        }
        // A write-back that forgot a photo link / AIlink mark keeps the slot
        // it was in, instead of the next linked picture piling up a layer.
        if (Array.isArray(next.layers) && Array.isArray(before.layers)) {
          for (const mark of ["photoLink", "aiLink"] as const) {
            const slots = new Set((before.layers as unknown[]).flatMap((raw) => {
              const l = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
              return l[mark] === true && typeof l.id === "string" ? [l.id] : [];
            }));
            next.layers.forEach((raw) => {
              if (!raw || typeof raw !== "object") return;
              const l = raw as Record<string, unknown>;
              if (typeof l.id === "string" && slots.has(l.id) && l.image && l[mark] === undefined) l[mark] = true;
            });
          }
        }
        if (Array.isArray(next.layers)) syncSketchCompat(next);
        else if (next.background === undefined && before.background) next.background = before.background;
        document = JSON.stringify(next);
      }
      if (document && source && kind === "three") {
        try {
          const next = JSON.parse(document) as Record<string, unknown>;
          const before = JSON.parse(source.document) as Record<string, unknown>;
          if (typeof next.syncViews !== "boolean") next.syncViews = before.syncViews !== false;
          if (typeof next.voxelsFromModel !== "boolean") next.voxelsFromModel = before.voxelsFromModel === true;
          document = JSON.stringify(next);
        } catch { /* checkEditableDocument already proved it parses */ }
      }
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [inserted] = await db
        .insert(schema.drawings)
        .values({
          title: args.title,
          document: document ?? JSON.stringify({ kind: "image", sourceId: args.sourceId ?? null }),
          origin: "sunny",
          sourceId: args.sourceId ?? null,
          ...(await placeForNewWork(ctx, source)),
          note: args.note || null,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("Write-back failed");
      if (args.pngBase64) {
        const key = await storePng(ctx, inserted.id, args.pngBase64);
        if (key) {
          await db.update(schema.drawings).set({ imageBlobKey: key }).where(eq(schema.drawings.id, inserted.id));
        }
      }
      if (kind === "sketch" || kind === "pixel" || kind === "three") {
        await rememberOpen(ctx, kind, inserted.id, true);
      }
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  savePixelArtCompact: defineAction({
    description: "Muse sends a whole Pixel 2D picture into the board in one call (use this for a whole new pixel picture; do not write 1024 cell colours one by one into savePolishedDrawing's document — that is slow and can blow the output limit and fail): send only title, size (such as 32, 16..192), palette (single character to #rrggbb, such as {\"G\":\"#3aa655\",\"K\":\"#222222\"}) and rows (size strings of size characters each, coloured by palette; '.' and characters the palette does not define are transparent; rows may also be one newline-joined string). A whole 32×32 picture is about 1KB and the server expands it into a complete pixel document (one frame, one layer, top-level cells matching the layer). Example: size:16, palette:{\"G\":\"#3aa655\"}, rows:[\"................\",\".....GGGG.......\", … 16 rows of 16 characters]. sourceId is optional (a Pixel 2D original's id): with it the new version stays in the original's folder and the original is untouched; without it the work goes into the Temporary folder. It synchronises to every device and opens automatically in Pixel 2D on the current control device. To change one frame or layer of an existing multi-frame, multi-layer pixel picture, still use savePolishedDrawing to preserve the frame and layer structure.",
    request: z.object({
      title: z.string().trim().min(1, "Give this pixel picture a name first").max(80),
      sourceId: z.number().int().positive().nullable().optional(),
      note: z.string().trim().max(500).optional(),
      size: z.number().int("size must be a whole number of cells, such as 32").min(16, "size is at least 16 cells").max(192, "size is at most 192 cells"),
      palette: pixelPaletteSchema,
      rows: pixelRowsSchema,
    }),
    response: z.object({ id: z.number(), size: z.number(), painted_cells: z.number() }),
    async handler(ctx, args) {
      const source = await compactSource(ctx, args.sourceId, "pixel", "Pixel 2D");
      const { cells, painted } = expandPixelArt(args.size, args.palette, args.rows);
      const document = pixelDocument(args.size, cells);
      checkEditableDocument(document, "pixel");
      const id = await saveCompactVersion(ctx, {
        title: args.title, source, document, mode: "pixel",
        note: args.note || `Whole pixel picture sent in one call: ${args.size}×${args.size} cells, ${painted} coloured.`,
      });
      return { id, size: args.size, painted_cells: painted };
    },
  }),

  saveSketchCompact: defineAction({
    description: "Muse sends a whole Sketch into the board in one call (use this for a whole new Sketch; do not write every line's pts point list one by one into savePolishedDrawing's document): shapes is an array of compact shapes with coordinates as [x,y] (default paper 900×1500, top-left 0,0). path takes an SVG path subset string and the server samples the curves: {t:\"path\",d:\"M 450 300 C 350 150 550 150 450 300 Z\",color:\"#e4572e\",w:8,fill:true} (M L H V C S Q T Z, upper/lower case absolute/relative both work, fill fills the closed shape); also points {t:\"points\",pts:[[x,y],…],color,w,fill,closed}, line/arrow/rect/ellipse {t,a:[x,y],b:[x,y],color,w,fill}, circle {t:\"circle\",at:[x,y],r,color,w,fill}, curve {t:\"curve\",a,c,b,color,w}, text {t:\"text\",at:[x,y],text,size,color} and eraser {t:\"eraser\",d,w}. mode:whole is a whole new one-layer drawing (the default with no sourceId); with a sourceId the default is append, adding the shapes to the original's current layer (layerId picks a layer), while replaceLayer replaces only that layer's strokes and leaves every other layer, the Background and the paper size exactly as they were; whole replaces the drawing with one layer. width/height/originX/originY are optional and default to the original's (900×1500, 0,0 with no original). A new version, the original untouched, staying in the original's folder (the Temporary folder with no sourceId), synchronised to every device and opened automatically in Sketch on the control device. For Grab or Background-layer edits that must preserve layer detail, still use savePolishedDrawing.",
    request: z.object({
      title: z.string().trim().min(1, "Give this drawing a name first").max(80),
      sourceId: z.number().int().positive().nullable().optional(),
      note: z.string().trim().max(500).optional(),
      mode: z.enum(["whole", "append", "replaceLayer"]).optional(),
      layerId: z.string().max(64).optional(),
      layerName: z.string().trim().min(1).max(24).optional(),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      originX: z.number().int().optional(),
      originY: z.number().int().optional(),
      shapes: z.array(compactShapeSchema).min(1, "shapes needs at least one item").max(1000),
    }),
    response: z.object({ id: z.number(), shapes: z.number(), mode: z.string() }),
    async handler(ctx, args) {
      const source = await compactSource(ctx, args.sourceId, "sketch", "Sketch");
      const mode = args.mode ?? (source ? "append" : "whole");
      if (mode !== "whole" && !source) {
        throw new Error(`mode=${mode} needs a sourceId (a Sketch original's id); for a whole new drawing use mode=whole or omit mode`);
      }
      const dims = (base: { width: number; height: number; originX: number; originY: number }) => {
        const width = args.width ?? base.width;
        const height = args.height ?? base.height;
        const originX = args.originX ?? base.originX;
        const originY = args.originY ?? base.originY;
        if (!isIntIn(width, 300, 2700) || !isIntIn(height, 300, 3300) || !isIntIn(originX, -2000, 2000) || !isIntIn(originY, -2000, 2000)) {
          throw new Error("Paper width must be 300..2700, height 300..3300 and originX/originY -2000..2000 (default 900×1500, 0,0)");
        }
        return { width, height, originX, originY };
      };
      let doc: Record<string, unknown>;
      let expanded: Record<string, unknown>[];
      if (mode === "whole") {
        expanded = expandSketchShapes(args.shapes, 1);
        const layer = {
          id: layerUid(), name: args.layerName ?? "Layer 1", visible: true, opacity: 1,
          shapes: expanded, image: null,
        };
        doc = {
          kind: "sketch", ...dims({ width: 900, height: 1500, originX: 0, originY: 0 }),
          layers: [layer], currentLayer: layer.id, shapes: [], background: null,
        };
      } else {
        const base = source ? sketchDocOf(source) : null;
        if (!base) throw new Error("The original could not be read, so its layers cannot be added to; write the whole drawing back with mode=whole, or read the original first with getLatestDrawing");
        const target = args.layerId
          ? base.layers.find((l) => l.id === args.layerId)
          : base.layers.find((l) => l.id === base.currentLayer) ?? base.layers[base.layers.length - 1];
        if (!target) {
          throw new Error(`layerId "${args.layerId}" is not among the original's layers (existing: ${base.layers.map((l) => `${l.name}=${l.id}`).join(", ")})`);
        }
        const maxSeq = Math.max(0, ...base.layers.flatMap((l) =>
          (Array.isArray(l.shapes) ? l.shapes : []).map((s) =>
            s && typeof s === "object" && typeof (s as { seq?: unknown }).seq === "number"
              ? (s as { seq: number }).seq : 0)));
        expanded = expandSketchShapes(args.shapes, maxSeq + 1);
        target.shapes = mode === "append"
          ? [...(Array.isArray(target.shapes) ? target.shapes : []), ...expanded]
          : expanded;
        doc = { ...base, ...dims(base), currentLayer: target.id };
      }
      syncSketchCompat(doc);
      const document = JSON.stringify(doc);
      checkEditableDocument(document, "sketch");
      const id = await saveCompactVersion(ctx, {
        title: args.title, source, document, mode: "sketch",
        note: args.note || `Whole Sketch sent in one call: ${expanded.length} shapes (${mode === "whole" ? "whole new drawing" : mode === "append" ? "added to one layer of the original" : "replaced one layer of the original"}).`,
      });
      return { id, shapes: expanded.length, mode };
    },
  }),

  saveVoxelSceneCompact: defineAction({
    description: "Muse sends a whole Pixel 3D block scene into the board in one call (use this for a whole scene; do not write voxels block by block into savePolishedDrawing's document): three compact forms may be mixed, later entries overwriting earlier ones in the same cell. fills range fills: {x:[-8,7],y:[0,0],z:[-8,7],block:\"grass\"} is a whole floor in one item (x/y/z are inclusive ranges, a single number is one cell; hollow:true keeps only the shell to save blocks, erase:true digs out, color:\"#rrggbb\" is a flat colour or block is a block type grass/dirt/stone/log/planks/leaves/sand/brick/glass/snow/gold/diamond). layers per-layer character maps: palette maps a single character to a colour or block name (such as {\"G\":\"grass\",\"W\":\"#f2f2f2\"}), layers:[{y:1,rows:[\"..GG..\",\"GGGGGG\"],x0:-3,z0:-1}], rows run along x and row order along z, '.'/space/characters the palette does not define are empty, and x0/z0 default to the space's back-left corner. voxels sparse single blocks: [[x,y,z,\"#rrggbb\" or \"grass\"],…]. Coordinates are x -width/2..width/2-1, z likewise, y 0 upward; the default space is 32×32×32 and space may pass {width,depth,height} to expand (even length/width, maximum 128). mode:replace swaps the whole scene's blocks for these (the default); add adds onto the original scene, overwriting the same cell. objects/lines keep the original scene's when omitted and are replaced when sent. Linking follows the usual rule: with syncViews on it marks syncPending:\"smooth\" and the smooth side recomputes from the new blocks when 3D is opened; with it off only Pixel 3D changes and the 3D model/smooth stay exactly as they were. At most 6000 blocks. A new version, the original scene untouched, staying in the original folder (the Temporary folder with no sourceId), synchronised to every device and opened automatically in Pixel 3D on the control device.",
    request: z.object({
      title: z.string().trim().min(1, "Give this scene a name first").max(80),
      sourceId: z.number().int().positive().nullable().optional(),
      note: z.string().trim().max(500).optional(),
      mode: z.enum(["replace", "add"]).optional(),
      space: z.object({
        width: z.number().int(), depth: z.number().int(), height: z.number().int(),
      }).optional(),
      palette: voxelPaletteSchema.optional(),
      fills: z.array(voxelFillSchema).max(2000).optional(),
      layers: z.array(voxelLayerSchema).max(256).optional(),
      voxels: z.array(voxelTupleSchema).max(6000).optional(),
      objects: z.array(z.object({
        id: z.string().max(64).optional(),
        type: z.enum(["box", "sphere", "cylinder"]),
        x: z.number(), y: z.number(), z: z.number(),
        scale: z.number().positive().max(20).optional(),
        color: z.string().max(20),
      })).max(40).optional(),
      lines: z.array(z.object({
        id: z.string().max(64).optional(),
        color: z.string().max(20),
        height: z.number().min(0).max(128).optional(),
        points: z.array(z.union([
          z.tuple([z.number(), z.number()]),
          z.object({ x: z.number(), z: z.number() }),
        ])).min(2).max(500),
      })).max(40).optional(),
    }),
    response: z.object({ id: z.number(), voxels: z.number(), mode: z.string() }),
    async handler(ctx, args) {
      if (!args.fills?.length && !args.layers?.length && !args.voxels?.length) {
        throw new Error("Give at least one of fills, layers or voxels: fills range fills, layers per-layer character maps, voxels sparse single blocks");
      }
      const source = await compactSource(ctx, args.sourceId, "three", "Pixel 3D/3D scene");
      const base = threeBaseDoc(source);
      const space = args.space ? spaceOf(args.space) : spaceOf(base.space);
      if (!space) {
        throw new Error("space must be {width,depth,height}: default 32×32×32, even length/width 32..128, height 32..128");
      }
      const mode = args.mode ?? "replace";
      const baseCells = new Map<string, CompactVoxel>();
      if (mode === "add" && Array.isArray(base.voxels)) {
        for (const raw of base.voxels) {
          const v = raw as Partial<CompactVoxel> | null;
          if (v && Number.isInteger(v.x) && Number.isInteger(v.y) && Number.isInteger(v.z) && typeof v.color === "string") {
            baseCells.set(`${v.x},${v.y},${v.z}`, v as CompactVoxel);
          }
        }
      }
      const cells = expandVoxels({
        space, palette: args.palette, fills: args.fills,
        layers: args.layers, voxels: args.voxels, base: baseCells,
      });
      const syncViews = base.syncViews !== false;
      const doc: Record<string, unknown> = {
        ...base,
        kind: "three",
        space,
        voxels: [...cells.values()],
        objects: args.objects
          ? args.objects.map((o) => ({ id: o.id ?? layerUid(), type: o.type, x: o.x, y: o.y, z: o.z, scale: o.scale ?? 1, color: o.color }))
          : Array.isArray(base.objects) ? base.objects : [],
        lines: args.lines
          ? args.lines.map((l) => ({
              id: l.id ?? layerUid(), color: l.color, height: l.height ?? 1,
              points: l.points.map((p) => Array.isArray(p) ? { x: p[0], z: p[1] } : p),
            }))
          : Array.isArray(base.lines) ? base.lines : [],
        view: "voxel",
        syncViews,
        // Linked: the smooth side is now stale and recomputes from the
        // new blocks when 3D is opened. Unlinked: only the voxel side
        // changed, model/smooth and any pending mark stay as they were.
        syncPending: syncViews ? "smooth" : (base.syncPending ?? null),
        voxelsFromModel: false,
      };
      const document = JSON.stringify(doc);
      checkEditableDocument(document, "three");
      const id = await saveCompactVersion(ctx, {
        title: args.title, source, document, mode: "three",
        note: args.note || `Whole block scene sent in one call: ${cells.size} blocks (${mode === "add" ? "added to the original scene" : "whole scene"}).`,
      });
      return { id, voxels: cells.size, mode };
    },
  }),

  saveModelCompact: defineAction({
    description: "Muse sends a 3D smooth model into the board in one call (use this for a parametric model; do not write the mesh positions/indices number by number into savePolishedDrawing's document): each primitives item is one part and the server expands them into a mesh with a colour per vertex. {type:\"box\"|\"sphere\"|\"cylinder\"|\"cone\",at:[x,y,z] part centre,size:[length,height,width] (for sphere/cylinder/cone length and width are diameters),color:\"#rrggbb\",rotX/rotY/rotZ degrees optional,segments circle subdivisions optional, default 24}. A duck, for example: body {type:\"sphere\",at:[0,3,0],size:[7,5,9],color:\"#ffd23e\"}, head {type:\"sphere\",at:[0,6.5,3.5],size:[4.5,4.5,4.5],color:\"#ffd23e\"}, beak {type:\"box\",at:[0,6,6.2],size:[3,1,2],color:\"#f08c1e\"} and two small sphere eyes. Coordinates share the block space (default 32×32×32, x/z -16..15, y 0 upward, 1 cell = 1 block) and the model's lowest point lands at the height it should. name is the model name (title when omitted). The original scene's voxels/objects/lines/space are preserved; with linking on and blocks that came from voxelising a model (or no blocks yet) it marks syncPending:\"voxels\" so switching to Pixel 3D re-voxelises from the new model; hand-built blocks are never overwritten by the model, and with linking off the two sides change independently. A new version, the original scene untouched, staying in the original folder (the Temporary folder with no sourceId), synchronised to every device and opened automatically in 3D showing the model on the control device. Existing meshes such as an imported STL or the earphone holder still go back through savePolishedDrawing.",
    request: z.object({
      title: z.string().trim().min(1, "Give this model a name first").max(80),
      sourceId: z.number().int().positive().nullable().optional(),
      note: z.string().trim().max(500).optional(),
      name: z.string().trim().min(1).max(60).optional(),
      space: z.object({
        width: z.number().int(), depth: z.number().int(), height: z.number().int(),
      }).optional(),
      primitives: z.array(primitiveSchema).min(1, "primitives needs at least one part").max(300),
    }),
    response: z.object({ id: z.number(), vertices: z.number(), triangles: z.number() }),
    async handler(ctx, args) {
      const source = await compactSource(ctx, args.sourceId, "three", "Pixel 3D/3D scene");
      const base = threeBaseDoc(source);
      const space = args.space ? spaceOf(args.space) : spaceOf(base.space);
      if (!space) {
        throw new Error("space must be {width,depth,height}: default 32×32×32, even length/width 32..128, height 32..128");
      }
      const built = buildPrimitiveMesh(args.primitives);
      const syncViews = base.syncViews !== false;
      const voxels = Array.isArray(base.voxels) ? base.voxels : [];
      const doc: Record<string, unknown> = {
        ...base,
        kind: "three",
        space,
        voxels,
        objects: Array.isArray(base.objects) ? base.objects : [],
        lines: Array.isArray(base.lines) ? base.lines : [],
        view: "model",
        model: {
          kind: "mesh",
          name: args.name ?? args.title,
          mesh: built.mesh,
          x: 0, y: Math.max(0, Math.round(built.minY * 1000) / 1000), z: 0,
          scale: 1, rotY: 0, tilt: false,
          color: args.primitives[0]?.color.toLowerCase() ?? "#888888",
        },
        syncViews,
        syncPending: syncViews && (base.voxelsFromModel === true || !voxels.length)
          ? "voxels"
          : (base.syncPending ?? null),
        voxelsFromModel: base.voxelsFromModel === true,
      };
      const document = JSON.stringify(doc);
      checkEditableDocument(document, "three");
      const id = await saveCompactVersion(ctx, {
        title: args.title, source, document, mode: "three",
        note: args.note || `Parametric model sent in one call: ${args.primitives.length} parts, expanded into ${built.triangles} triangles.`,
      });
      return { id, vertices: built.vertices, triangles: built.triangles };
    },
  }),

  addBlockWorldScene: defineAction({
    description: "Add a whole block world to current Pixel 3D: castle with towers, gate and flags, snowy mountains and mines, waterfall, river and bridge, separated Steve/Villager/Creeper/Zombie/Skeleton/Enderman, pig/sheep/cow/chicken, chest, crafting table, furnace, TNT, bed and farm, over two thousand hollow-wall blocks for phone performance. Fresh-read first, preserve existing blocks, turn linking off, change only Pixel 3D while 3D model/smooth/objects/lines stay put, write a Muse version that opens automatically, keep original and Undo, and do not add twice.",
    request: z.object({}),
    response: z.object({ id: z.number(), added: z.number(), total: z.number(), already: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const board = await ensureBoard(ctx, "three");
      let source = await drawingById(ctx, board.threeId);
      if (!source || modeOf(source.document) !== "three") {
        const now = new Date();
        const [made] = await db.insert(schema.drawings).values({
          title: "Pixel 3D",
          document: JSON.stringify({ kind: "three", space: { width: 32, depth: 32, height: 32 }, voxels: [], objects: [], lines: [], view: "voxel", model: null, smooth: null, syncViews: false, syncPending: null, voxelsFromModel: false }),
          isDraft: true, ...(await placeForNewWork(ctx)), createdAt: now, updatedAt: now,
        }).returning({ id: schema.drawings.id });
        source = made ? await drawingById(ctx, made.id) : null;
      }
      if (!source) throw new Error("Pixel 3DcurrentsceneNot found");
      const before = JSON.parse(source.document) as Record<string, unknown>;
      const existing = (Array.isArray(before.voxels) ? before.voxels : []).filter(
        (v): v is { x: number; y: number; z: number } =>
          Boolean(v) && typeof v === "object" && ["x", "y", "z"].every((k) => typeof (v as Record<string, unknown>)[k] === "number"),
      );
      if (before.blockWorldScene === "v1") {
        return { id: source.id, added: 0, total: existing.length, already: true };
      }
      // What is already standing keeps its blocks; the scene fills in around it.
      const occupied = new Set(existing.map((v) => `${v.x},${v.y},${v.z}`));
      const added = buildBlockWorldScene().filter((v) => !occupied.has(`${v.x},${v.y},${v.z}`));
      if (existing.length + added.length > 6000) {
        throw new Error(`Current scene already has ${existing.length} blocks; adding the whole block world would exceed 6000 and slow phones. Clear some or create a new scene first`);
      }
      // Only the Pixel 3D side changes: link off, no pending catch-up that could
      // later recompute the 3D side, and model/smooth/objects/lines are the
      // source's own, byte for byte through the spread.
      const next = {
        ...before,
        kind: "three",
        // An expanded room stays expanded; the world itself stands where it always did.
        space: spaceOf(before.space) ?? { width: 32, depth: 32, height: 32 },
        voxels: [...existing, ...added],
        objects: Array.isArray(before.objects) ? before.objects : [],
        lines: Array.isArray(before.lines) ? before.lines : [],
        view: "voxel",
        syncViews: false,
        syncPending: null,
        voxelsFromModel: false,
        blockWorldScene: "v1",
      };
      const document = JSON.stringify(next);
      checkEditableDocument(document, "three");
      const now = new Date();
      const [inserted] = await db.insert(schema.drawings).values({
        title: "Block world · Castle, landscape and creatures",
        document,
        origin: "sunny",
        sourceId: source.id,
        ...(await placeForNewWork(ctx, source)),
        note: `Pixel 3D now has a castle, snowy mountains, waterfall, river and bridge, Steve, Villager, Creeper, Zombie, Skeleton, Enderman, pig, sheep, cow and chicken, plus chest, crafting table, furnace, TNT, bed and farm, ${existing.length + added.length} blocks in total. Linking is off, only Pixel 3D changed and 3D is untouched; Undo returns before it.`,
        createdAt: now,
        updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("Block world could not be saved");
      await storeUndoHistory(ctx, inserted.id, trimHistory([source.document], []));
      await rememberOpen(ctx, "three", inserted.id, true);
      // Frame the whole scene on the next open, keeping every other setting.
      try {
        const settings = JSON.parse((await boardRow(ctx))?.settings || "{}") as Record<string, unknown>;
        settings.camera = { yaw: 0.55, pitch: 0.5, distance: 60 };
        await patchBoard(ctx, { settings: JSON.stringify(settings) });
      } catch { /* the scene is saved either way; the camera is a convenience */ }
      ctx.invalidateQueries();
      return { id: inserted.id, added: added.length, total: existing.length + added.length, already: false };
    },
  }),

  renameDrawing: defineAction({
    description: "Rename one work in Assets.",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1, "Name cannot be empty").max(60),
    }),
    response: z.object({ id: z.number(), title: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.update(schema.drawings).set({ title: args.title }).where(eq(schema.drawings.id, args.id));
      ctx.invalidateQueries();
      return { id: args.id, title: args.title };
    },
  }),

  listFolders: defineAction({
    description: "List all Assets folders: visible system Temporary folder at 7 days by default, nine system default folders matching Sketch/Pixel 2D/3D/Pixel 3D/AI Image/Photos/Video/Audio/Live Video with kind=default, area and permanent default, and user multilevel folders permanent by default, each with parent and retention_days where 0 is permanent.",
    request: z.object({}),
    response: z.object({ folders: z.array(folderSchema) }),
    async handler(ctx) {
      await ensureTempFolder(ctx);
      await ensureDefaultFolders(ctx);
      return { folders: (await allFolders(ctx)).map(folderSummary) };
    },
  }),

  createFolder: defineAction({
    description: "Create an Assets folder: empty parentId is a project folder such as a game name, otherwise a nested subfolder; withExamples also creates Characters/Items/Monsters/Scenes. User folders are permanent by default.",
    request: z.object({
      name: z.string().trim().min(1, "Name the folder first").max(40),
      parentId: z.number().int().positive().nullable(),
      withExamples: z.boolean().default(false),
    }),
    response: z.object({ folder: folderSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await ensureTempFolder(ctx);
      await ensureDefaultFolders(ctx);
      const folders = await allFolders(ctx);
      const parent = args.parentId == null ? null : folders.find((f) => f.id === args.parentId) ?? null;
      if (args.parentId != null && !parent) throw new Error("Parent folder was not found");
      if (parent?.kind === "temp") throw new Error("No subfolders under Temporary folder; default and custom folders can contain them");
      let depth = 0;
      for (let at = parent; at; at = folders.find((f) => f.id === at?.parentId) ?? null) depth += 1;
      if (depth >= 12) throw new Error("Nesting is already very deep; tidy it before adding more");
      if (folders.some((f) => f.parentId === args.parentId && f.name === args.name)) {
        throw new Error("A folder with this name already exists here. Choose another name");
      }
      const now = new Date();
      const [inserted] = await db
        .insert(schema.folders)
        .values({ name: args.name, parentId: args.parentId, kind: "project", retentionDays: 0, createdAt: now, updatedAt: now })
        .returning();
      if (!inserted) throw new Error("Folder could not be created. Try again");
      if (args.withExamples) {
        for (const name of ["Characters", "Items", "Monsters", "scene"]) {
          await db.insert(schema.folders).values({
            name, parentId: inserted.id, kind: "project", retentionDays: 0, createdAt: now, updatedAt: now,
          });
        }
      }
      ctx.invalidateQueries();
      return { folder: folderSummary(inserted) };
    },
  }),

  renameFolder: defineAction({
    description: "Rename a user folder in Assets; system Temporary and nine default folders cannot be renamed.",
    request: z.object({ id: z.number().int().positive(), name: z.string().trim().min(1, "Name cannot be empty").max(40) }),
    response: z.object({ folder: folderSchema }),
    async handler(ctx, args) {
      const folder = await folderById(ctx, args.id);
      if (!folder) throw new Error("This folder was not found");
      if (folder.kind !== "project") throw new Error(folder.kind === "temp" ? "Temporary folder is a system folder and cannot be renamed" : "Default folders match tab areas and cannot be renamed");
      const folders = await allFolders(ctx);
      if (folders.some((f) => f.id !== folder.id && f.parentId === folder.parentId && f.name === args.name)) {
        throw new Error("A folder with this name already exists here. Choose another name");
      }
      await ctx.db<typeof schema>().update(schema.folders)
        .set({ name: args.name, updatedAt: new Date() }).where(eq(schema.folders.id, args.id));
      ctx.invalidateQueries();
      return { folder: folderSummary({ ...folder, name: args.name }) };
    },
  }),

  setFolderRetention: defineAction({
    description: "Set a folder retention property: 0 permanent, positive days automatically deletes unfavourited work unchanged for that long. Temporary defaults to 7 days, user folders permanent and changeable to 7/30 days or permanent; nine default folders are permanent and favourites always exempt.",
    request: z.object({ id: z.number().int().positive(), days: z.number().int().min(0).max(3650) }),
    response: z.object({ folder: folderSchema }),
    async handler(ctx, args) {
      const folder = await folderById(ctx, args.id);
      if (!folder) throw new Error("This folder was not found");
      if (folder.kind === "default") throw new Error("Default folders are kept permanently and not automatically deleted");
      await ctx.db<typeof schema>().update(schema.folders)
        .set({ retentionDays: args.days, updatedAt: new Date() }).where(eq(schema.folders.id, args.id));
      if (folder.kind === "temp") await patchBoard(ctx, { retentionDays: args.days });
      ctx.invalidateQueries();
      return { folder: folderSummary({ ...folder, retentionDays: args.days }) };
    },
  }),

  deleteFolder: defineAction({
    description: "Delete a user folder itself, moving work and subfolders up one level or to Unfiled without losing work; system Temporary and nine default folders cannot be deleted.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const folder = await folderById(ctx, args.id);
      if (!folder) return { ok: false };
      if (folder.kind !== "project") throw new Error(folder.kind === "temp" ? "Temporary folder is a system folder and cannot be deleted" : "Default folders match tab areas and cannot be deleted");
      const db = ctx.db<typeof schema>();
      await db.update(schema.folders).set({ parentId: folder.parentId, updatedAt: new Date() })
        .where(eq(schema.folders.parentId, folder.id));
      await db.update(schema.drawings).set({ folderId: folder.parentId })
        .where(eq(schema.drawings.folderId, folder.id));
      await db.delete(schema.folders).where(eq(schema.folders.id, folder.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  moveDrawings: defineAction({
    description: "Move one or more works to any folder level, empty folderId for Unfiled; default/custom retention applies, permanent by default, Temporary retention if moved back. Moving deleted trash anywhere except Temporary restores it; use moveDrawingsToDefaultFolders for area filing.",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(5000),
      folderId: z.number().int().positive().nullable(),
    }),
    response: z.object({ moved: z.array(z.number()) }),
    async handler(ctx, args) {
      if (args.folderId != null && !(await folderById(ctx, args.folderId))) throw new Error("Destination folder was not found");
      const temp = await ensureTempFolder(ctx);
      const db = ctx.db<typeof schema>();
      const moved: number[] = [];
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row) continue;
        // Lifting a deleted work out of the Temporary folder bin into any other
        // folder (or Unfiled) is exactly how it is kept: the deletion mark
        // goes, and the new folder's retention counts from now, so an old
        // work cannot land in a 30-day folder already expired.
        const retrieved = Boolean(row.trashedAt) && args.folderId !== temp.id;
        await db.update(schema.drawings).set({
          folderId: args.folderId,
          ...(retrieved ? { trashedAt: null, updatedAt: new Date() } : {}),
        }).where(eq(schema.drawings.id, id));
        moved.push(id);
      }
      ctx.invalidateQueries();
      return { moved };
    },
  }),

  moveDrawingsToDefaultFolders: defineAction({
    description: "Move ticked content by current tab area to matching system default folders Sketch, Pixel 2D, 3D, Pixel 3D, AI Image, Photos, Video, Audio or Live Video, with 3D by shown smooth/pixel view and voice packs as Audio files into Audio/Voice. Defaults are permanent, deleted items are restored, unticked items stay put, including Temporary voice packs returning to Audio/Voice.",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(5000),
    }),
    response: z.object({
      moved: z.array(z.object({
        id: z.number(), folder_id: z.number(), folder_name: z.string(), area: z.string(),
      })),
      skipped_ids: z.array(z.number()),
    }),
    async handler(ctx, args) {
      const defaults = await ensureDefaultFolders(ctx);
      const byArea = new Map(defaults.flatMap((f) => f.area ? [[f.area, f] as const] : []));
      const db = ctx.db<typeof schema>();
      const moved: { id: number; folder_id: number; folder_name: string; area: string }[] = [];
      const skipped: number[] = [];
      for (const id of [...new Set(args.ids)]) {
        const row = await drawingById(ctx, id);
        const area = row ? assetTypeOf(row.document) : "";
        // A Voice pack that ended up in the Temporary folder (deleted, then fetched
        // back, say) files into Audio/Voice, not loose among the sounds.
        const folder = row && voicePackDoc(row) ? await ensureVoicePackFolder(ctx) : byArea.get(area);
        if (!row || !folder) {
          skipped.push(id);
          continue;
        }
        await db.update(schema.drawings).set({
          folderId: folder.id,
          ...(row.trashedAt ? { trashedAt: null, updatedAt: new Date() } : {}),
        }).where(eq(schema.drawings.id, id));
        moved.push({ id, folder_id: folder.id, folder_name: folder.name, area });
      }
      ctx.invalidateQueries();
      return { moved, skipped_ids: skipped };
    },
  }),

  previewTransferDrawings: defineAction({
    description: "Preview ticked Assets copy/move destination: ready, conflict for same-named destination files asked one by one with a later-duplicates tick, or skip with reason. Names ignore type, deleted trash does not conflict, duplicates within the batch do, and copying into the same folder gets a copy name. Preview only; execute with transferDrawings.",
    request: z.object({
      operation: z.enum(["copy", "move"]),
      ids: z.array(z.number().int().positive()).min(1).max(5000),
      folderId: z.number().int().positive().nullable(),
    }),
    response: z.object({
      items: z.array(z.object({
        id: z.number(), title: z.string(), target_title: z.string(),
        status: z.enum(["ready", "conflict", "skip"]),
        conflict_count: z.number(), reason: z.string(),
      })),
      retention_days: z.number(),
    }),
    async handler(ctx, args) {
      if (args.folderId != null && !(await folderById(ctx, args.folderId))) throw new Error("Destination folder was not found");
      return {
        items: await planTransfer(ctx, args.operation, args.ids, args.folderId),
        retention_days: (await ensureTempFolder(ctx)).retentionDays,
      };
    },
  }),

  transferDrawings: defineAction({
    description: "Copy or move ticked Assets work to a folder, empty for Unfiled. Copies are independent with content, image/video/audio files, tags, favourite and undo history. Duplicate rules match: decisions replace sends destination old file to Temporary trash recoverable for 7 days by default before placing new, skip leaves it, and undecided duplicates stay put. Deleted trash moving/copying out is restored. Muse must preview and ask about duplicates rather than decide.",
    request: z.object({
      operation: z.enum(["copy", "move"]),
      ids: z.array(z.number().int().positive()).min(1).max(5000),
      folderId: z.number().int().positive().nullable(),
      decisions: z.array(z.object({
        id: z.number().int().positive(),
        action: z.enum(["replace", "skip"]),
      })).max(5000).default([]),
    }),
    response: z.object({
      done: z.array(z.object({ id: z.number(), new_id: z.number().nullable(), title: z.string() })),
      replaced_ids: z.array(z.number()),
      skipped: z.array(z.object({ id: z.number(), title: z.string(), reason: z.string() })),
      retention_days: z.number(),
    }),
    async handler(ctx, args) {
      if (args.folderId != null && !(await folderById(ctx, args.folderId))) throw new Error("Destination folder was not found");
      const temp = await ensureTempFolder(ctx);
      const db = ctx.db<typeof schema>();
      const plan = await planTransfer(ctx, args.operation, args.ids, args.folderId);
      const decisions = new Map(args.decisions.map((d) => [d.id, d.action]));
      const done: { id: number; new_id: number | null; title: string }[] = [];
      const replaced: number[] = [];
      const skipped: { id: number; title: string; reason: string }[] = [];
      for (const item of plan) {
        if (item.status === "skip") {
          skipped.push({ id: item.id, title: item.title, reason: item.reason });
          continue;
        }
        if (item.status === "conflict" && decisions.get(item.id) !== "replace") {
          skipped.push({ id: item.id, title: item.title, reason: "Destination has a duplicate; not replaced" });
          continue;
        }
        const row = await drawingById(ctx, item.id);
        if (!row) {
          skipped.push({ id: item.id, title: item.title, reason: "Not found" });
          continue;
        }
        if (item.status === "conflict") {
          replaced.push(...await trashSameName(ctx, args.folderId, row.title, row.id));
        }
        if (args.operation === "copy") {
          const newId = await copyDrawingRow(ctx, row, args.folderId, item.target_title);
          done.push({ id: row.id, new_id: newId, title: item.target_title });
        } else {
          const retrieved = Boolean(row.trashedAt) && args.folderId !== temp.id;
          await db.update(schema.drawings).set({
            folderId: args.folderId,
            ...(retrieved ? { trashedAt: null, updatedAt: new Date() } : {}),
          }).where(eq(schema.drawings.id, row.id));
          done.push({ id: row.id, new_id: null, title: row.title });
        }
      }
      ctx.invalidateQueries();
      return { done, replaced_ids: replaced, skipped, retention_days: temp.retentionDays };
    },
  }),

  previewFolderTransfer: defineAction({
    description: "Preview whole-folder copy/move to a destination, empty parentId for top level: same-named subfolder means merge with recursive subfolder merging and duplicate files asked one by one with later-duplicates tick; otherwise ready whole tree, or skip with reason such as system folder move, own subtree or already there. Copying in place gets a copy name. Preview only.",
    request: z.object({
      operation: z.enum(["copy", "move"]),
      folderId: z.number().int().positive(),
      parentId: z.number().int().positive().nullable(),
    }),
    response: z.object({
      status: z.enum(["ready", "conflict", "skip"]), title: z.string(), target_title: z.string(),
      reason: z.string(), work_count: z.number(), folder_count: z.number(),
      merge: z.boolean(),
      conflicts: z.array(z.object({
        id: z.number(), title: z.string(), conflict_count: z.number(), where: z.string(),
      })),
      retention_days: z.number(),
    }),
    async handler(ctx, args) {
      return {
        ...await planFolderTransfer(ctx, args.operation, args.folderId, args.parentId),
        retention_days: (await ensureTempFolder(ctx)).retentionDays,
      };
    },
  }),

  transferFolder: defineAction({
    description: "Copy or move a folder with subfolders and all content to a destination, empty parentId for top level. Without a same-named folder move the whole tree; copies are independent, excluding deleted trash and generating video, and system folder copies become permanent custom folders. Same-named folders merge recursively. Duplicate decisions replace old files into Temporary trash recoverable for 7 days by default or skip, undecided stay put and moved skips remain original. Muse previews and asks first.",
    request: z.object({
      operation: z.enum(["copy", "move"]),
      folderId: z.number().int().positive(),
      parentId: z.number().int().positive().nullable(),
      decisions: z.array(z.object({
        id: z.number().int().positive(),
        action: z.enum(["replace", "skip"]),
      })).max(5000).default([]),
    }),
    response: z.object({
      done: z.boolean(), folder_id: z.number().nullable(), title: z.string(),
      work_count: z.number(), skipped_works: z.number(), merge: z.boolean(),
      source_kept: z.boolean(),
      replaced_ids: z.array(z.number()), reason: z.string(), retention_days: z.number(),
    }),
    async handler(ctx, args) {
      const temp = await ensureTempFolder(ctx);
      const plan = await planFolderTransfer(ctx, args.operation, args.folderId, args.parentId);
      const base = {
        done: false, folder_id: null, title: plan.target_title, work_count: 0,
        skipped_works: 0, merge: plan.merge, source_kept: false,
        replaced_ids: [] as number[], reason: plan.reason,
        retention_days: temp.retentionDays,
      };
      if (plan.status === "skip") return base;
      const folder = await folderById(ctx, args.folderId);
      if (!folder) return { ...base, reason: "This folder was not found" };
      const db = ctx.db<typeof schema>();
      const tree = await folderTree(ctx, folder.id);
      const matched = plan.merge
        ? await folderMergeMatches(ctx, folder, args.parentId, tree)
        : new Map<number, FolderRow>();
      const conflictIds = new Set(plan.conflicts.map((c) => c.id));
      const decisions = new Map(args.decisions.map((d) => [d.id, d.action]));
      const replaced: number[] = [];
      let skippedWorks = 0;
      // One file into its target folder, honouring the replace answers.
      const placeWork = async (row: Row, targetId: number): Promise<boolean> => {
        if (conflictIds.has(row.id)) {
          if (decisions.get(row.id) !== "replace") { skippedWorks++; return false; }
          replaced.push(...await trashSameName(ctx, targetId, row.title, row.id));
        }
        if (args.operation === "copy") {
          if (row.trashedAt || videoDoc(row)?.status === "pending") { skippedWorks++; return false; }
          await copyDrawingRow(ctx, row, targetId, row.title);
        } else {
          await db.update(schema.drawings).set({ folderId: targetId })
            .where(eq(schema.drawings.id, row.id));
        }
        return true;
      };

      if (args.operation === "move" && !plan.merge) {
        await db.update(schema.folders)
          .set({ parentId: args.parentId, name: plan.target_title, updatedAt: new Date() })
          .where(eq(schema.folders.id, folder.id));
        ctx.invalidateQueries();
        return { ...base, done: true, folder_id: folder.id, work_count: plan.work_count, reason: "" };
      }

      if (args.operation === "copy") {
        // Matched folders take the contents in; the rest are created
        // parents-first, then every work lands in its own folder.
        const targetOf = new Map<number, number>();
        for (const old of tree) {
          const existing = matched.get(old.id);
          if (existing) { targetOf.set(old.id, existing.id); continue; }
          const [inserted] = await db.insert(schema.folders).values({
            name: old.id === folder.id ? plan.target_title : old.name,
            parentId: old.id === folder.id ? args.parentId : targetOf.get(old.parentId ?? -1) ?? args.parentId,
            kind: "project",
            retentionDays: old.kind === "project" ? old.retentionDays : 0,
          }).returning({ id: schema.folders.id });
          if (!inserted) throw new Error(`“${old.name}” could not be copied. Try again.`);
          targetOf.set(old.id, inserted.id);
        }
        const rows = await db.select().from(schema.drawings)
          .orderBy(asc(schema.drawings.createdAt), asc(schema.drawings.id));
        let works = 0;
        for (const row of rows) {
          if (row.folderId == null || !targetOf.has(row.folderId)) continue;
          if (await placeWork(row, targetOf.get(row.folderId) ?? 0)) works++;
        }
        ctx.invalidateQueries();
        return {
          ...base, done: true, folder_id: targetOf.get(folder.id) ?? null,
          work_count: works, skipped_works: skippedWorks, replaced_ids: replaced, reason: "",
        };
      }

      // Moving into a same-name folder: matched folders hand their files
      // over, an unmatched subfolder is reparented whole, and a source
      // folder goes only once nothing is left in it — a file the user
      // said not to replace stays where it was, folder and all.
      let works = 0;
      for (const old of tree) {
        const target = matched.get(old.id);
        if (target) {
          const rows = (await db.select().from(schema.drawings))
            .filter((r) => r.folderId === old.id && !r.trashedAt);
          for (const row of rows) if (await placeWork(row, target.id)) works++;
        } else if (old.parentId != null && matched.has(old.parentId)) {
          const subtree = new Set((await folderTree(ctx, old.id)).map((f) => f.id));
          works += (await db.select().from(schema.drawings))
            .filter((r) => r.folderId != null && subtree.has(r.folderId) && !r.trashedAt).length;
          await db.update(schema.folders)
            .set({ parentId: matched.get(old.parentId)?.id ?? args.parentId, updatedAt: new Date() })
            .where(eq(schema.folders.id, old.id));
        }
      }
      for (const old of [...tree].reverse()) {
        if (!matched.has(old.id)) continue;
        const leftWorks = (await db.select().from(schema.drawings)).some((r) => r.folderId === old.id);
        const leftFolders = (await allFolders(ctx)).some((f) => f.parentId === old.id);
        if (!leftWorks && !leftFolders) {
          await db.delete(schema.folders).where(eq(schema.folders.id, old.id));
        }
      }
      const sourceKept = Boolean(await folderById(ctx, folder.id));
      ctx.invalidateQueries();
      return {
        ...base, done: true, folder_id: matched.get(folder.id)?.id ?? null,
        work_count: works, skipped_works: skippedWorks, source_kept: sourceKept,
        replaced_ids: replaced, reason: "",
      };
    },
  }),

  deleteFolderWithContents: defineAction({
    description: "Delete a custom folder with subfolders and all content: content goes whole to Temporary trash marked deleted and individually recoverable for 7 days by default, folder itself is deleted. System folders cannot be deleted; deleteFolder only removes a folder and moves work up.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      deleted_ids: z.array(z.number()), retention_days: z.number(),
    }),
    async handler(ctx, args) {
      const folder = await folderById(ctx, args.id);
      if (!folder) throw new Error("This folder was not found");
      if (folder.kind !== "project") {
        throw new Error(folder.kind === "temp" ? "Temporary folder is a system folder and cannot be deleted" : "Default folders match tab areas and cannot be deleted");
      }
      const deleted = await removeFolderTree(ctx, folder.id);
      ctx.invalidateQueries();
      return { deleted_ids: deleted, retention_days: (await ensureTempFolder(ctx)).retentionDays };
    },
  }),

  setDrawingTags: defineAction({
    description: "Tag one or more works Characters/Items/Monsters/Scenes or custom: replace sets the group, add appends to existing tags.",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(500),
      tags: z.array(z.string().max(40)).max(12),
      mode: z.enum(["replace", "add"]).default("replace"),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row) continue;
        const tags = cleanTags(args.mode === "add" ? [...tagsOf(row), ...args.tags] : args.tags);
        await db.update(schema.drawings).set({ tags: JSON.stringify(tags) }).where(eq(schema.drawings.id, id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setFavoriteMany: defineAction({
    description: "Bulk favourite or unfavourite work; favourites are never automatically deleted or bulk-deleted, and favouriting deleted trash restores it.",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500), favorite: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row) continue;
        if (args.favorite && row.trashedAt) await restoreRow(ctx, row);
        await db.update(schema.drawings).set({ favorite: args.favorite }).where(eq(schema.drawings.id, id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getAiState: defineAction({
    description: "Fresh-read AI current prompt, style, size, current image, all generation history with content and prompt together and independent generations, plus AI Image to Sketch one-way ai_link; Muse calls this before chat requests.",
    request: z.object({}),
    response: z.object({
      prompt: z.string(),
      style: z.string(),
      size: z.string(),
      current: aiImageSchema.nullable(),
      history: z.array(aiImageSchema),
      ai_link: z.boolean(),
      ai_link_layer_id: z.string().nullable(),
    }),
    async handler(ctx) {
      return aiState(ctx);
    },
  }),

  updateAiPrompt: defineAction({
    description: "Write AI prompt and optional style/size back to the board prompt box; typing synchronises automatically and Muse calls this after revising a prompt in chat.",
    request: z.object({
      prompt: z.string().max(1000),
      style: aiStyleSchema.optional(),
      size: aiSizeSchema.optional(),
    }),
    response: z.object({ ok: z.boolean(), prompt: z.string(), style: z.string(), size: z.string() }),
    async handler(ctx, args) {
      await patchBoard(ctx, {
        aiPrompt: args.prompt,
        ...(args.style ? { aiStyle: args.style } : {}),
        ...(args.size ? { aiSize: args.size } : {}),
      });
      const state = await aiState(ctx);
      ctx.invalidateQueries();
      return { ok: true, prompt: state.prompt, style: state.style, size: state.size };
    },
  }),

  clearAiPrompt: defineAction({
    description: "Clear AI prompt and current result with no popup, first automatically filing current prompt/image as AI history in the Temporary folder unless identical there, recoverable for 7 days by default. Generated images stay, style/size unchanged, and current carries on-screen prompt/style/size so unsynchronised words are not lost.",
    request: z.object({ current: aiCurrentSchema.optional() }),
    response: z.object({ ok: z.boolean(), saved_id: z.number().nullable(), retention_days: z.number(), message: z.string() }),
    async handler(ctx, args) {
      const kept = await keepCurrentAiInTemp(ctx, args.current);
      await patchBoard(ctx, { aiPrompt: "", aiImageId: null });
      ctx.invalidateQueries();
      return { ok: true, saved_id: kept.id, retention_days: kept.retention_days, message: kept.message };
    },
  }),

  generateAiImage: defineAction({
    description: "Generate a new current AI image from prompt, style pixel/product/three/illustration and size square/portrait/landscape. The same prompt can be drawn repeatedly, each independent in history and Assets; no popup, and current prompt/image first go to Temporary folder if not already identical there.",
    request: z.object({
      prompt: z.string().trim().min(1, "Write a prompt first").max(1000),
      style: aiStyleSchema,
      size: aiSizeSchema,
    }),
    response: z.object({ image: aiImageSchema, saved_id: z.number().nullable(), message: z.string() }),
    async handler(ctx, args) {
      const kept = await keepCurrentAiInTemp(ctx, args, null, false);
      const previous = await aiGenerationCount(ctx, args.prompt, args.style, args.size);
      await patchBoard(ctx, { aiPrompt: args.prompt, aiStyle: args.style, aiSize: args.size });
      // The stored prompt stays exactly what the user wrote. On a repeat,
      // only the request to the image model adds that this is another
      // independent draw, so "generate another" does not aim at a copy.
      const again = previous
        ? `\nThis is independent generation ${previous + 1} for the same prompt. Preserve the requested subject and key details, but use a different composition, view, pose or detail arrangement without violating the prompt, so this is clearly different from earlier results.`
        : "";
      let media;
      try {
        media = await ctx.tool.generate_media(
          `${args.prompt}\nStyle: ${AI_STYLES[args.style]}. No watermark or unrelated text.${again}`,
          { orientation: args.size },
        );
      } catch {
        throw new Error("AI image could not be generated; prompt is saved. Try again later.");
      }
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [inserted] = await db
        .insert(schema.drawings)
        .values({
          title: `${args.prompt.slice(0, 28)} · AI Image`,
          document: JSON.stringify({ kind: "image", ai: true, prompt: args.prompt, style: args.style, size: args.size }),
          imageBlobKey: media.blobKey,
          origin: "sunny",
          ...(await placeForNewWork(ctx)),
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("AI image was generated but could not be saved. Try again.");
      await patchBoard(ctx, { aiImageId: inserted.id });
      ctx.invalidateQueries();
      const row = await drawingById(ctx, inserted.id);
      const image = row ? await aiImage(ctx, row) : null;
      if (!image) throw new Error("AI image could not be saved. Try again.");
      return { image, saved_id: kept.id, message: kept.message };
    },
  }),

  restoreAiVersion: defineAction({
    description: "Select one AI history item directly, including kept-before-replacement items, with no popup or confirmation. Current prompt, style, size and image first automatically become AI history in Temporary folder, including ungenerated edits and without identical duplicates, recoverable for 7 days by default; selected image, prompt, style and size return and other history stays. current carries on-screen fields; Muse uses the same automatic filing path.",
    request: z.object({ id: z.number().int().positive(), current: aiCurrentSchema.optional() }),
    response: z.object({
      image: aiImageSchema, saved_id: z.number().nullable(),
      retention_days: z.number(), message: z.string(),
    }),
    async handler(ctx, args) {
      const found = await drawingById(ctx, args.id);
      const row = found ? await restoreRow(ctx, found) : null;
      const image = row ? await aiImage(ctx, row) : null;
      if (!row || !image) throw new Error("This AI history image was not found.");
      const kept = await keepCurrentAiInTemp(ctx, args.current, row);
      await patchBoard(ctx, { aiPrompt: image.prompt, aiStyle: image.style, aiSize: image.size, aiImageId: image.id });
      ctx.invalidateQueries();
      return { image, saved_id: kept.id, retention_days: kept.retention_days, message: kept.message };
    },
  }),

  setAiLink: defineAction({
    description: "Toggle the AI Image and Sketch one-way link, visible only in AI Image and never Sketch, either/or with photo link and both off by default, synchronised as ai_link. Turning it on turns photo link off with explanation. Because AI has a prompt and strokes cannot become one, only AI Image flows to Sketch. Off means generation/history never change Sketch except manual Put on board or Translucent tracing. On sends current, new and selected history to the selected Sketch layer, Background bottom by default or another layer via setAiLinkLayer. No confirmation or popup; only selected layer changes, others including Background stay, and only its old content goes to Temporary folder for 7 days by default, never the whole sketch. Undo returns to before linking, so AI can sit above Background.",
    request: z.object({ on: z.boolean() }),
    response: z.object({ ai_link: z.boolean(), photo_link: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const before = await ensureBoard(ctx);
      // Sketch link either/or: both switches default off, and turning this one
      // on turns the photo one off in the same write, never both at once.
      await patchBoard(ctx, {
        aiLink: args.on,
        ...(args.on ? { photoLink: false } : {}),
        pendingPhotoLink: null,
      });
      ctx.invalidateQueries();
      return {
        ai_link: args.on,
        photo_link: args.on ? false : before.photoLink,
        message: args.on
          ? `${before.photoLink ? "The photo link that was on has automatically turned off (Sketch links to either Photos or AI Image). " : ""}AI one-way link is on: only AI Image flows to the selected Sketch layer (Background at the very bottom by default), and Sketch never changes AI Image or its prompt. Only the selected layer changes, others including Background remain untouched; if it had content, only that old layer enters the Temporary folder, with no popup`
          : "AI one-way link is off. Generation and AI history selections will not touch Sketch; use Put on board to keep drawing or Translucent tracing manually",
      };
    },
  }),

  setAiLinkLayer: defineAction({
    description: "Choose the Sketch layer for AI one-way linking, only in the AI switch and synchronised as ai_link_layer_id. Null is Background, reusing a bottom AI link layer or creating one below untouched layers. An existing current Sketch id becomes the AI layer and only it changes; missing layers are rejected. Off saves settings only; on sends current AI directly with no popup and files only selected old content in Temporary folder.",
    request: z.object({ layerId: z.string().max(80).nullable() }),
    response: z.object({
      ai_link_layer_id: z.string().nullable(), layer_name: z.string(), message: z.string(),
    }),
    async handler(ctx, args) {
      const board = await ensureBoard(ctx);
      const checked = await checkedLinkLayerId(ctx, board, args.layerId);
      await patchBoard(ctx, { aiLinkLayerId: checked.id });
      ctx.invalidateQueries();
      return {
        ai_link_layer_id: checked.id, layer_name: checked.name,
        message: board.aiLink
          ? `AI link layer selected “${checked.name}”`
          : `AI link layer selected “${checked.name}”. Linking is still off; when on, AI Image will enter this layer`,
      };
    },
  }),

  putAiOnSketch: defineAction({
    description: "Send one AI image one-way to the selected Sketch layer, Background bottom by default or another existing layer; omitted layerId uses saved settings, null Background. Draw is opaque and selects it, trace makes it translucent and selects a drawing layer. Paper size and other layers stay, Sketch never changes AI/prompt/history, empty or already-correct sketches are handled directly. No confirmation or popup; only selected layer changes and only its old content goes to Temporary folder for 7 days by default, never whole sketch. Undo returns, AI can sit above Background, and same image already there preserves strokes.",
    request: z.object({
      id: z.number().int().positive(),
      mode: z.enum(["draw", "trace"]).default("draw"),
      layerId: z.string().max(80).nullable().optional(),
    }),
    response: aiLinkResultSchema,
    async handler(ctx, args) {
      return putAiIntoSketch(ctx, args.id, args.mode, args.layerId);
    },
  }),

  requestVideo: defineAction({
    description: "Generate Video animation from the latest selected source drawing and action prompt in the background, first creating a generating video, then playing and exporting MP4/GIF in Video. Regeneration keeps only latest per source after success and never deletes favourites.",
    request: z.object({
      sourceId: z.number().int().positive().nullable(),
      sourceTitle: z.string().max(80),
      prompt: z.string().trim().min(1, "Write an action first, such as make the child run").max(500),
      imageBase64: z.string().min(100).max(6_000_000),
      mimeType: z.enum(["image/png", "image/jpeg"]),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      await patchBoard(ctx, { videoPrompt: args.prompt });
      return createVideoJob(ctx, args);
    },
  }),

  getVideoState: defineAction({
    description: "Get Video state: action prompt, source kind sketch/pixel/three/ai/drawing, and latest video per source plus favourites with prompt, status, favourite and playback URL; Muse calls this for spoken changes.",
    request: z.object({}),
    response: z.object({
      prompt: z.string(),
      source_kind: z.string(),
      source_id: z.number().nullable(),
      videos: z.array(z.object({
        id: z.number(), title: z.string(), prompt: z.string(), status: z.string(),
        source_id: z.number().nullable(), source_title: z.string(), favorite: z.boolean(),
        url: z.string().nullable(), created_at: z.string(),
      })),
    }),
    async handler(ctx) {
      const state = await ensureBoard(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.drawings).where(isNull(schema.drawings.trashedAt)).orderBy(desc(schema.drawings.createdAt)).limit(250);
      const videos = [];
      for (const row of rows) {
        const doc = videoDoc(row);
        if (!doc) continue;
        videos.push({
          id: row.id, title: row.title, prompt: doc.prompt, status: doc.status,
          source_id: row.sourceId, source_title: doc.sourceTitle ?? "", favorite: row.favorite,
          url: doc.videoBlobKey ? await blobUrl(ctx, doc.videoBlobKey) : null,
          created_at: row.createdAt.toISOString(),
        });
      }
      return { prompt: state.videoPrompt, source_kind: state.videoSourceKind, source_id: state.videoSourceId, videos };
    },
  }),

  updateVideoState: defineAction({
    description: "Write Video action prompt and source drawing to the server; board edits synchronise and Muse calls this after spoken prompt changes so Video updates.",
    request: z.object({
      prompt: z.string().max(500).optional(),
      sourceKind: z.enum(["sketch", "pixel", "three", "ai", "drawing"]).optional(),
      sourceId: z.number().int().positive().nullable().optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await patchBoard(ctx, {
        ...(args.prompt !== undefined ? { videoPrompt: args.prompt } : {}),
        ...(args.sourceKind ? { videoSourceKind: args.sourceKind } : {}),
        ...(args.sourceId !== undefined ? { videoSourceId: args.sourceId } : {}),
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  regenerateVideo: defineAction({
    description: "Regenerate video from a new prompt after spoken changes, defaulting to latest video original image or fromVideoId. Success replaces same-source old video, keeps latest and favourites. If original changed, ask the user to regenerate in Video for latest art.",
    request: z.object({
      prompt: z.string().trim().min(1).max(500).optional(),
      fromVideoId: z.number().int().positive().optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const state = await ensureBoard(ctx);
      const prompt = args.prompt?.trim() || state.videoPrompt.trim();
      if (!prompt) throw new Error("No action prompt yet. Write an action first.");
      let base = args.fromVideoId ? await drawingById(ctx, args.fromVideoId) : null;
      if (!base) {
        const rows = await db.select().from(schema.drawings).where(isNull(schema.drawings.trashedAt)).orderBy(desc(schema.drawings.createdAt)).limit(250);
        base = rows.find((r) => videoDoc(r)) ?? null;
      }
      const baseDoc = base ? videoDoc(base) : null;
      if (!base || !baseDoc) throw new Error("No video to regenerate yet; generate the first version in Video.");
      const [image] = await db.select().from(schema.videoSourceImages)
        .where(eq(schema.videoSourceImages.videoId, base.id)).limit(1);
      const imageBase64 = image?.imageBase64 ?? baseDoc.imageBase64;
      if (!imageBase64) throw new Error("This version original artwork image was not kept; select the original in Video and regenerate.");
      await patchBoard(ctx, { videoPrompt: prompt });
      return createVideoJob(ctx, {
        sourceId: base.sourceId,
        sourceTitle: baseDoc.sourceTitle ?? "",
        prompt,
        imageBase64,
        mimeType: image?.mimeType ?? baseDoc.mimeType ?? "image/png",
      });
    },
  }),

  getVideoJob: defineAction({
    description: "Get a pending background video task: user drawing image base64 and action prompt.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      id: z.number(),
      prompt: z.string(),
      sourceTitle: z.string(),
      imageBase64: z.string(),
      mimeType: z.string(),
    }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      const doc = row ? videoDoc(row) : null;
      const db = ctx.db<typeof schema>();
      const [image] = await db.select().from(schema.videoSourceImages)
        .where(eq(schema.videoSourceImages.videoId, args.id)).limit(1);
      const imageBase64 = image?.imageBase64 ?? doc?.imageBase64;
      if (!row || !doc || !imageBase64) throw new Error("This video task was not found or is already finished.");
      return {
        id: row.id,
        prompt: doc.prompt,
        sourceTitle: doc.sourceTitle ?? "",
        imageBase64,
        mimeType: image?.mimeType ?? doc.mimeType ?? "image/png",
      };
    },
  }),

  saveVideoResult: defineAction({
    description: "Write generated video back to TalkCanvas, mp4Base64 optionally as $file; on failure pass one English error. Result plays and exports MP4/GIF in Assets.",
    request: z.object({
      id: z.number().int().positive(),
      mp4Base64: z.string().max(160_000_000).optional(),
      error: z.string().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      const doc = row ? videoDoc(row) : null;
      if (!row || !doc) throw new Error("This video task was not found.");
      const db = ctx.db<typeof schema>();
      let next: VideoDoc;
      const bytes = args.mp4Base64 ? base64ToBytes(args.mp4Base64) : null;
      if (bytes && bytes.length > 1000) {
        const key = `videos/${args.id}.mp4`;
        await ctx.blobs.put(key, bytes, { contentType: "video/mp4" });
        next = { kind: "video", prompt: doc.prompt, status: "done", sourceTitle: doc.sourceTitle, videoBlobKey: key };
      } else {
        next = {
          kind: "video",
          prompt: doc.prompt,
          status: "failed",
          sourceTitle: doc.sourceTitle,
          error: args.error?.trim() || "Video could not be generated; action prompt remains. Try again.",
        };
      }
      await db.update(schema.drawings).set({ document: JSON.stringify(next), updatedAt: new Date() }).where(eq(schema.drawings.id, args.id));
      // Success overwrites the previous video for this source (favourites stay).
      if (next.status === "done") await pruneSourceVideos(ctx, args.id, row.sourceId, doc.sourceTitle, false);
      ctx.invalidateQueries();
      return { id: args.id, status: next.status };
    },
  }),

  getStorage: defineAction({
    description: "Assets storage data: each work size, favourite, folder, open state and expiry from folder retention, plus total use and Temporary retention.",
    request: z.object({}),
    response: z.object({
      total_bytes: z.number(),
      retention_days: z.number(),
      items: z.array(z.object({
        id: z.number(), title: z.string(), mode: z.string(), asset_type: z.string(), origin: z.string(),
        is_draft: z.boolean(), favorite: z.boolean(), open: z.boolean(), folder_id: z.number().nullable(),
        status: z.string().nullable(), source_id: z.number().nullable(),
        bytes: z.number(), imageUrl: z.string().nullable(), video_url: z.string().nullable(),
        created_at: z.string(), updated_at: z.string(), expires_at: z.string().nullable(),
        trashed_at: z.string().nullable(),
      })),
    }),
    async handler(ctx) {
      await ensureBoard(ctx);
      const temp = await ensureTempFolder(ctx);
      const folderMap = new Map((await allFolders(ctx)).map((f) => [f.id, f]));
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.drawings).orderBy(desc(schema.drawings.updatedAt));
      const sources = await db.select().from(schema.videoSourceImages);
      const photoBytes = await db.select().from(schema.photoImages);
      const audioBytes = await db.select().from(schema.audioFiles);
      const historyRows = await db.select().from(schema.undoHistories);
      const historyBytes = new Map(historyRows.map((h) => [h.drawingId, h.past.length + h.future.length]));
      const blobSizes = new Map((await ctx.blobs.list()).map((b) => [b.key, b.sizeBytes]));
      const open = await openIds(ctx);
      const protectedIds = await openIds(ctx, false);
      const items = await Promise.all(rows.map(async (row) => {
        const doc = videoDoc(row);
        const bytes =
          (row.imageBlobKey ? blobSizes.get(row.imageBlobKey) ?? 0 : 0) +
          (doc?.videoBlobKey ? blobSizes.get(doc.videoBlobKey) ?? 0 : 0) +
          row.document.length +
          (sources.find((s) => s.videoId === row.id)?.imageBase64.length ?? 0) +
          (photoBytes.find((s) => s.photoId === row.id)?.imageBase64.length ?? 0) +
          (audioBytes.find((s) => s.audioId === row.id)?.audioBase64.length ?? 0) +
          ((audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey) ? blobSizes.get(audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey ?? "") ?? 0 : 0) +
          (historyBytes.get(row.id) ?? 0);
        return {
          id: row.id, title: row.title, mode: modeOf(row.document), asset_type: assetTypeOf(row.document), origin: row.origin,
          is_draft: row.isDraft, favorite: row.favorite, open: open.has(row.id), folder_id: row.folderId,
          status: doc?.status ?? null, source_id: row.sourceId, bytes,
          imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
          video_url: doc?.videoBlobKey ? await blobUrl(ctx, doc.videoBlobKey) : null,
          created_at: row.createdAt.toISOString(), updated_at: row.updatedAt.toISOString(),
          // Binned work counts from the deletion, favourite or not;
          // ordinary work from its last change, favourites exempt.
          expires_at: expiryOf(row, folderMap, protectedIds)?.toISOString() ?? null,
          trashed_at: row.trashedAt ? row.trashedAt.toISOString() : null,
        };
      }));
      const blobTotal = [...blobSizes.values()].reduce((a, b) => a + b, 0);
      const dbTotal = rows.reduce((a, r) => a + r.document.length, 0)
        + sources.reduce((a, s) => a + s.imageBase64.length, 0)
        + photoBytes.reduce((a, s) => a + s.imageBase64.length, 0)
        + audioBytes.reduce((a, s) => a + s.audioBase64.length, 0)
        + historyRows.reduce((a, h) => a + h.past.length + h.future.length, 0);
      return { total_bytes: blobTotal + dbTotal, retention_days: temp.retentionDays, items };
    },
  }),

  setFavorite: defineAction({
    description: "Favourite/keep a drawing, video or AI image so automatic cleanup and bulk deletion skip it, restoring deleted trash, or remove favourite.",
    request: z.object({ id: z.number().int().positive(), favorite: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const row = await drawingById(ctx, args.id);
      if (args.favorite && row?.trashedAt) await restoreRow(ctx, row);
      await db.update(schema.drawings).set({ favorite: args.favorite }).where(eq(schema.drawings.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteMany: defineAction({
    description: "Bulk delete selected work of any area/type into Temporary trash whole and marked deleted, recoverable or movable for 7 days by default before daily cleanup; favourites and existing trash are skipped, returning trashed ids and retention days.",
    request: z.object({ ids: z.array(z.number().int().positive()).max(5000) }),
    response: z.object({ deleted: z.array(z.number()), retention_days: z.number() }),
    async handler(ctx, args) {
      const deleted: number[] = [];
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row || row.favorite) continue;
        if (await trashRow(ctx, row)) deleted.push(id);
      }
      ctx.invalidateQueries();
      return { deleted, retention_days: (await ensureTempFolder(ctx)).retentionDays };
    },
  }),

  restoreDrawings: defineAction({
    description: "Restore deleted trash by removing the deleted mark, leaving ordinary Temporary work with retention restarting now; move or favourite to keep longer. Muse first identifies non-null trashed_at in listDrawings, then calls this or opens photo/audio directly.",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }),
    response: z.object({ restored: z.array(z.number()) }),
    async handler(ctx, args) {
      const restored: number[] = [];
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row?.trashedAt) continue;
        await restoreRow(ctx, row);
        restored.push(id);
      }
      if (restored.length) ctx.invalidateQueries();
      return { restored };
    },
  }),

  deleteForever: defineAction({
    description: "Immediately delete one Temporary trash work forever with files, unrecoverable; undeleted work cannot use this and must enter trash first. Only call when the user explicitly says delete forever.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row?.trashedAt) return { ok: false };
      await deleteRow(ctx, args.id);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  previewEmptyTempFolder: defineAction({
    description: "Preview Assets Temporary clear: no ids means all, ids means selected temporary content. Deleted, ordinary and favourite items count; open, in-use, processing and originals referenced by kept work or undo remain so current canvas and project images survive. Preview only; moveDrawings transfers.",
    request: z.object({ ids: z.array(z.number().int().positive()).max(5000).optional() }),
    response: z.object({
      total_count: z.number(),
      delete_ids: z.array(z.number()),
      delete_count: z.number(),
      trashed_count: z.number(),
      ordinary_count: z.number(),
      favorite_count: z.number(),
      bytes: z.number(),
      kept_open_count: z.number(),
      kept_referenced_count: z.number(),
      unavailable_count: z.number(),
    }),
    async handler(ctx, args) {
      const plan = await tempFolderEmptyPlan(ctx);
      const requested = args.ids ? new Set(args.ids) : null;
      const inScope = (row: Row) => !requested || requested.has(row.id);
      const scopeRows = plan.tempRows.filter(inScope);
      const eligible = plan.eligible.filter(inScope);
      const deleteIds = eligible.map((row) => row.id);
      return {
        total_count: scopeRows.length,
        delete_ids: deleteIds,
        delete_count: deleteIds.length,
        trashed_count: eligible.filter((row) => row.trashedAt).length,
        ordinary_count: eligible.filter((row) => !row.trashedAt).length,
        favorite_count: eligible.filter((row) => row.favorite).length,
        bytes: plan.bytesFor(deleteIds),
        kept_open_count: plan.keptOpen.filter(inScope).length,
        kept_referenced_count: plan.keptReferenced.filter(inScope).length,
        unavailable_count: requested ? requested.size - scopeRows.length : 0,
      };
    },
  }),

  emptyTempFolder: defineAction({
    description: "After the user sees previewEmptyTempFolder counts and explicitly confirms, permanently clear confirmed Temporary content including deleted, ordinary and favourites with files and undo, unrecoverable. Server rechecks safe confirmed ids only; open/in-use/processing, referenced, newly arrived and other folder content stay.",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(5000) }),
    response: z.object({
      deleted: z.array(z.number()),
      skipped_ids: z.array(z.number()),
      failed_ids: z.array(z.number()),
      bytes: z.number(),
      kept_open_count: z.number(),
      kept_referenced_count: z.number(),
    }),
    async handler(ctx, args) {
      const plan = await tempFolderEmptyPlan(ctx);
      const eligible = new Set(plan.eligible.map((row) => row.id));
      const requested = [...new Set(args.ids)];
      const skipped = requested.filter((id) => !eligible.has(id));
      const deleted: number[] = [];
      const failed: number[] = [];
      for (const id of requested.filter((item) => eligible.has(item))) {
        try {
          await deleteRow(ctx, id);
          deleted.push(id);
        } catch {
          failed.push(id);
        }
      }
      if (deleted.length) ctx.invalidateQueries();
      return {
        deleted,
        skipped_ids: skipped,
        failed_ids: failed,
        bytes: plan.bytesFor(deleted),
        kept_open_count: plan.keptOpen.length,
        kept_referenced_count: plan.keptReferenced.length,
      };
    },
  }),

  updateRetention: defineAction({
    description: "Set system Temporary folder retention, 7 days by default and 0 permanent; other folders have their own retention and favourites are always exempt.",
    request: z.object({ days: z.number().int().min(0).max(365) }),
    response: z.object({ retention_days: z.number() }),
    async handler(ctx, args) {
      const temp = await ensureTempFolder(ctx);
      await ctx.db<typeof schema>().update(schema.folders)
        .set({ retentionDays: args.days, updatedAt: new Date() }).where(eq(schema.folders.id, temp.id));
      await patchBoard(ctx, { retentionDays: args.days });
      ctx.invalidateQueries();
      return { retention_days: args.days };
    },
  }),

  cleanupExpired: defineAction({
    description: "Daily automatic cleanup really deletes expired work by folder retention, Temporary 7 days and user folders permanent by default. Trash counts from deletion and favourites count too; ordinary work counts from modification, favourites, open drawings and Background originals stay, while Temporary photos, recordings/audio and live frames expire even if open in their areas.",
    request: z.object({}),
    response: z.object({ deleted: z.array(z.number()), retention_days: z.number() }),
    async handler(ctx) {
      await ensureBoard(ctx);
      const temp = await ensureTempFolder(ctx);
      const folderMap = new Map((await allFolders(ctx)).map((f) => [f.id, f]));
      const db = ctx.db<typeof schema>();
      const open = await openIds(ctx, false);
      const rows = await db.select().from(schema.drawings);
      const deleted: number[] = [];
      for (const row of rows) {
        const expires = expiryOf(row, folderMap, open);
        if (!expires || expires.getTime() > Date.now()) continue;
        await deleteRow(ctx, row.id);
        deleted.push(row.id);
      }
      if (deleted.length) ctx.invalidateQueries();
      return { deleted, retention_days: temp.retentionDays };
    },
  }),

  getPhotoState: defineAction({
    description: "Get Photos state: open photo with edit document and all photo versions; restores Photos and updates after Muse write-backs.",
    request: z.object({}),
    response: z.object({
      current: photoSummarySchema.nullable(),
      photos: z.array(photoSummarySchema),
      history: historyCountsSchema,
      photo_link: z.boolean(),
      photo_link_layer_id: z.string().nullable(),
    }),
    async handler(ctx) {
      const state = await ensureBoard(ctx);
      const db = ctx.db<typeof schema>();
      const rows = (await db.select().from(schema.drawings)
        .where(and(like(schema.drawings.document, '%"kind":"photo"%'), isNull(schema.drawings.trashedAt)))
        .orderBy(desc(schema.drawings.updatedAt), desc(schema.drawings.id)).limit(650))
        .filter((row) => photoDoc(row));
      const photos = await Promise.all(rows.map((row) => photoSummary(ctx, row)));
      const current = photos.find((p) => p.id === state.photoId) ?? photos[0] ?? null;
      return { current, photos, history: countsOf(await undoHistoryOf(ctx, current?.id)), photo_link: state.photoLink, photo_link_layer_id: state.photoLinkLayerId };
    },
  }),

  setPhotoLink: defineAction({
    description: "Toggle the visible Photos/Sketch link only in Photos, either/or with AI one-way link and both off by default; turning this on turns AI off with explanation and synchronises. Off means photo actions never change Sketch and Background photos freeze before edits. On sends current, new, uploaded, opened, live-frame and Muse versions to the selected layer, Background bottom by default or another via setPhotoLinkLayer, with no confirmation or popup and only selected layer changing. Same photo edits update that layer with strokes put. New replacements file only old selected content in Temporary folder with layer name and before linking, frozen for 7 days by default; others remain, Undo returns, moving/favouriting keeps it. Empty Sketch links directly; full 12 layers without a usable layer honestly refuses. Read photo_link rather than guessing.",
    request: z.object({ on: z.boolean() }),
    response: z.object({
      photo_link: z.boolean(),
      ai_link: z.boolean(),
      link: photoLinkResultSchema,
      sketch_id: z.number().nullable(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const before = await ensureBoard(ctx);
      // Sketch link either/or, the other half of setAiLink: both default off,
      // turning the photo one on turns the AI one off in the same write.
      await patchBoard(ctx, {
        photoLink: args.on,
        ...(args.on ? { aiLink: false } : {}),
        pendingPhotoLink: null,
      });
      const switched = args.on && before.aiLink
        ? "The AI Image one-way link that was on has automatically turned off (Sketch links to either Photos or AI Image). "
        : "";
      const temp = await ensureTempFolder(ctx);
      const quiet = photoLinkResult(temp.retentionDays);
      if (!args.on) {
        ctx.invalidateQueries();
        return {
          photo_link: false, ai_link: before.aiLink, link: quiet, sketch_id: (await ensureBoard(ctx)).sketchId,
          message: "Link is off. Later photos, uploads and edits will not touch Sketch, and the image already there stays as it was",
        };
      }
      const board = await ensureBoard(ctx);
      const current = await currentPhotoRow(ctx, board);
      if (!current) {
        ctx.invalidateQueries();
        return {
          photo_link: true, ai_link: false, link: quiet, sketch_id: board.sketchId,
          message: `${switched}Link is on. There is no photo yet; taking or uploading one sends it to the selected Sketch layer (Background at the very bottom by default). Only that layer changes, others including Background remain untouched; only its old content enters the Temporary folder, with no popup`,
        };
      }
      const link = await putPhotoIntoSketch(ctx, current.id, "link");
      ctx.invalidateQueries();
      return {
        photo_link: true, ai_link: false, link, sketch_id: (await ensureBoard(ctx)).sketchId,
        message: link.message
          ? `${switched}Link is on. ${link.message}`
          : `${switched}Link is on. This photo is already in the selected Sketch layer and later edits update it; new or uploaded photos link directly with no popup. Only that layer changes, others including Background remain untouched, and its old content enters the Temporary folder separately`,
      };
    },
  }),

  setPhotoLinkLayer: defineAction({
    description: "Choose the Sketch layer for photo linking only in the Photos switch, synchronised as photo_link_layer_id. Null is Background, reusing or creating the bottom photo layer below untouched layers. Existing current Sketch id becomes photo layer and only it changes; missing layers are rejected. Off saves settings; on sends current photo directly with no popup and files only selected old content in Temporary folder.",
    request: z.object({ layerId: z.string().max(80).nullable() }),
    response: z.object({
      photo_link_layer_id: z.string().nullable(), layer_name: z.string(),
      link: photoLinkResultSchema, sketch_id: z.number().nullable(), message: z.string(),
    }),
    async handler(ctx, args) {
      const board = await ensureBoard(ctx);
      const checked = await checkedLinkLayerId(ctx, board, args.layerId);
      await patchBoard(ctx, { photoLinkLayerId: checked.id });
      const quiet = await quietPhotoLink(ctx);
      if (!board.photoLink) {
        ctx.invalidateQueries();
        return {
          photo_link_layer_id: checked.id, layer_name: checked.name, link: quiet,
          sketch_id: board.sketchId,
          message: `Photo link layer selected “${checked.name}”. Linking is still off; when on, photos will enter this layer`,
        };
      }
      const current = await currentPhotoRow(ctx, board);
      if (!current) {
        ctx.invalidateQueries();
        return {
          photo_link_layer_id: checked.id, layer_name: checked.name, link: quiet,
          sketch_id: board.sketchId,
          message: `Photo link layer selected “${checked.name}”. There is no photo yet; taking or uploading one will put it in this layer`,
        };
      }
      const link = await putPhotoIntoSketch(ctx, current.id, "link", checked.id);
      ctx.invalidateQueries();
      return {
        photo_link_layer_id: checked.id, layer_name: checked.name, link,
        sketch_id: (await ensureBoard(ctx)).sketchId,
        message: link.message
          ? `Photo link layer selected “${checked.name}”. ${link.message}`
          : `Photo link layer selected “${checked.name}”; the current photo is already in this layer`,
      };
    },
  }),

  putPhotoOnSketch: defineAction({
    description: "Send a photo directly to the selected Sketch layer with no confirmation or popup, Background bottom by default or another existing layer; omitted layerId uses saved settings, null Background. Trace is manual translucent Sketch tracing, link is a new current photo while on. Only selected layer changes; its old content alone goes to Temporary folder with layer name and before linking, frozen for 7 days by default, others remain and Undo returns. Same photo preserves strokes; manual tracing works while off, link mode does not.",
    request: z.object({
      id: z.number().int().positive(),
      mode: z.enum(["link", "trace"]).default("trace"),
      layerId: z.string().max(80).nullable().optional(),
    }),
    response: z.object({ link: photoLinkResultSchema, sketch_id: z.number().nullable() }),
    async handler(ctx, args) {
      const photo = await drawingById(ctx, args.id);
      if (!photo || !photoDoc(photo)) throw new Error("This photo was not found.");
      const board = await ensureBoard(ctx);
      if (args.mode === "link" && !board.photoLink) {
        return {
          link: photoLinkResult((await ensureTempFolder(ctx)).retentionDays, {
            message: "Photo linking is off, so nothing was linked and original Sketch content is untouched.",
          }),
          sketch_id: board.sketchId,
        };
      }
      const link = await putPhotoIntoSketch(ctx, args.id, args.mode, args.layerId);
      return { link, sketch_id: (await ensureBoard(ctx)).sketchId };
    },
  }),

  getCurrentPhoto: defineAction({
    description: "Muse calls this before chat photo edits: current Photos title, size, original format, manual edit log and prompt below the photo shared by user and Muse; includeImage:true adds current imageBase64 to decode, view and edit, then saveMusePhoto, while setPhotoPrompt changes text only.",
    request: z.object({ includeImage: z.boolean().default(false), id: z.number().int().positive().optional() }),
    response: z.object({
      photo: photoSummarySchema.nullable(),
      // The prompt below the photo, the same as document.sunnyRequest.
      prompt: z.string(),
      format: z.string(),
      imageBase64: z.string().nullable(),
      mimeType: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const state = await ensureBoard(ctx);
      const row = await drawingById(ctx, args.id ?? state.photoId);
      const doc = row ? photoDoc(row) : null;
      if (!row || !doc) return { photo: null, prompt: "", format: FORMAT, imageBase64: null, mimeType: null };
      const db = ctx.db<typeof schema>();
      const [image] = args.includeImage
        ? await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, row.id)).limit(1)
        : [];
      return {
        photo: await photoSummary(ctx, row), prompt: doc.sunnyRequest ?? "", format: FORMAT,
        imageBase64: image?.imageBase64 ?? null, mimeType: image?.mimeType ?? null,
      };
    },
  }),

  setPhotoPrompt: defineAction({
    description: "Write the Photos prompt box for this photo, one shared text for user typing and Muse inserting or revising in chat, updating within seconds without replacing typing. Omitted id is current, empty prompt clears; text only, no image edit. To edit, getCurrentPhoto then saveMusePhoto or user taps Ask Muse to edit from this.",
    request: z.object({
      id: z.number().int().positive().optional(),
      prompt: z.string().max(500),
    }),
    response: z.object({ id: z.number(), prompt: z.string(), prompt_at: z.number() }),
    async handler(ctx, args) {
      const state = await ensureBoard(ctx);
      const row = await drawingById(ctx, args.id ?? state.photoId);
      const doc = row ? photoDoc(row) : null;
      if (!row || !doc) throw new Error("This photo was not found.");
      // Prompt only: updatedAt stays put, so typing never reloads the
      // picture, reorders the versions, or restarts the folder retention.
      const promptAt = Date.now();
      await ctx.db<typeof schema>().update(schema.drawings)
        .set({ document: JSON.stringify({ ...doc, sunnyRequest: args.prompt, sunnyRequestAt: promptAt }) })
        .where(eq(schema.drawings.id, row.id));
      ctx.invalidateQueries();
      return { id: row.id, prompt: args.prompt, prompt_at: promptAt };
    },
  }),

  uploadPhoto: defineAction({
    description: "Save a new image work: Photos camera/library opens by default, Sketch Import/Grab and spoken Grab use openInPhoto:false without stealing current photo. Client converts PNG, JPG/JPEG/JFIF, WebP, GIF first frame, BMP, SVG, AVIF, ICO and decodable HEIC/HEIF/TIFF to JPEG/PNG, records original format, enters Temporary folder, and Background originals are not automatically deleted.",
    request: z.object({
      title: z.string().trim().min(1).max(80),
      document: z.string().min(2).max(50_000),
      imageBase64: z.string().min(100).max(20_000_000),
      mimeType: photoMimeSchema,
      // Sketch Import/Grab saves image work only without replacing the current photo.
      openInPhoto: z.boolean().default(true),
    }),
    response: z.object({ photo: photoSummarySchema, link: photoLinkResultSchema }),
    async handler(ctx, args) {
      checkPhotoDocument(args.document);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [inserted] = await db.insert(schema.drawings)
        // Phone shots and uploads alike start in the Temporary folder (7 days by default).
        .values({ title: args.title, document: args.document, folderId: (await ensureTempFolder(ctx)).id, tags: "[]", createdAt: now, updatedAt: now })
        .returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("Photo could not be saved. Try again.");
      await storePhotoImage(ctx, inserted.id, args.imageBase64, args.mimeType);
      if (args.openInPhoto) await patchBoard(ctx, { photoId: inserted.id });
      // SketchImport/Grab (openInPhoto:false) place their own layer and are
      // never linkage; a shot or upload links only with the switch on.
      const link = args.openInPhoto ? await linkCurrentPhoto(ctx, inserted.id) : await quietPhotoLink(ctx);
      ctx.invalidateQueries();
      const row = await drawingById(ctx, inserted.id);
      if (!row) throw new Error("Photo could not be saved. Try again.");
      return { photo: await photoSummary(ctx, row), link };
    },
  }),

  autosavePhoto: defineAction({
    description: "Autosave Photos live after crop, rotate, flip, brightness/contrast/saturation, filters, mosaic/blur and Undo/Redo; lines, shapes, text and eraser stay in Sketch. Current image and edit state go to server so Muse reads latest.",
    request: z.object({
      id: z.number().int().positive(),
      document: z.string().min(2).max(50_000),
      imageBase64: z.string().min(100).max(20_000_000).optional(),
      mimeType: photoMimeSchema.optional(),
      // A real edit (not a plain re-save): snapshot the picture it replaces.
      commit: z.boolean().optional(),
    }),
    response: z.object({ id: z.number(), saved_at: z.string(), history: historyCountsSchema, link: photoLinkResultSchema }),
    async handler(ctx, args) {
      const incoming = checkPhotoDocument(args.document);
      const row = await drawingById(ctx, args.id);
      const before = row ? photoDoc(row) : null;
      if (!row || !before) throw new Error("This photo was not found.");
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // Before the bytes change: off freezes this photo out of every
      // sketch, on links it over first if it was not in the open sketch.
      const link = args.imageBase64 ? await beforePhotoRewrite(ctx, args.id) : await quietPhotoLink(ctx);
      let history = await undoHistoryOf(ctx, args.id);
      if (args.commit && args.imageBase64) {
        const snapshot = await currentPhotoSnapshot(ctx, args.id, before);
        if (snapshot) {
          history = trimHistory([...history.past, snapshot], [], PHOTO_HISTORY_STEPS, 8_000_000);
          await storeUndoHistory(ctx, args.id, history);
        }
      }
      // The prompt box has its own action (setPhotoPrompt, user and Muse
      // alike): an image autosave carrying a stale copy must not undo
      // whichever of them wrote in the box last.
      const document = JSON.stringify({
        ...incoming,
        sunnyRequest: before.sunnyRequest ?? incoming.sunnyRequest ?? "",
        sunnyRequestAt: before.sunnyRequestAt ?? incoming.sunnyRequestAt,
      });
      await db.update(schema.drawings).set({ document, updatedAt: now, trashedAt: null })
        .where(eq(schema.drawings.id, args.id));
      if (args.imageBase64 && args.mimeType) await storePhotoImage(ctx, args.id, args.imageBase64, args.mimeType);
      await patchBoard(ctx, { photoId: args.id });
      return { id: args.id, saved_at: now.toISOString(), history: countsOf(history), link };
    },
  }),

  photoHistoryStep: defineAction({
    description: "Undo/Redo one Photos step from server snapshots, latest 12, surviving refresh, reopening and chat; current image swaps with that step and the other side records the replaced image.",
    request: z.object({ id: z.number().int().positive(), dir: z.enum(["undo", "redo"]) }),
    response: z.object({ ok: z.boolean(), saved_at: z.string(), history: historyCountsSchema, link: photoLinkResultSchema }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      const doc = row ? photoDoc(row) : null;
      if (!row || !doc) throw new Error("This photo was not found.");
      const h = await undoHistoryOf(ctx, args.id);
      const target = photoSnapshotOf(args.dir === "undo" ? h.past[h.past.length - 1] : h.future[0]);
      const current = await currentPhotoSnapshot(ctx, args.id, doc);
      if (!target || !current) return { ok: false, saved_at: row.updatedAt.toISOString(), history: countsOf(h), link: await quietPhotoLink(ctx) };
      const link = await beforePhotoRewrite(ctx, args.id);
      const next = trimHistory(
        args.dir === "undo" ? h.past.slice(0, -1) : [...h.past, current],
        args.dir === "undo" ? [current, ...h.future] : h.future.slice(1),
        PHOTO_HISTORY_STEPS, 8_000_000,
      );
      await storeUndoHistory(ctx, args.id, next);
      const now = new Date();
      const nextDoc: PhotoDoc = {
        ...doc,
        width: target.width || doc.width, height: target.height || doc.height,
        editLog: [...(doc.editLog ?? []).slice(-39), args.dir === "undo" ? "Undo" : "Redo"],
      };
      await ctx.db<typeof schema>().update(schema.drawings)
        .set({ document: JSON.stringify(nextDoc), updatedAt: now })
        .where(eq(schema.drawings.id, args.id));
      await storePhotoImage(ctx, args.id, target.imageBase64, target.mimeType);
      await patchBoard(ctx, { photoId: args.id });
      return { ok: true, saved_at: now.toISOString(), history: countsOf(next), link };
    },
  }),

  openPhoto: defineAction({
    description: "Open a photo or version in Photos; opening deleted Temporary trash restores it, such as when later shots are worse than the first.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ photo: photoSummarySchema, link: photoLinkResultSchema }),
    async handler(ctx, args) {
      const found = await drawingById(ctx, args.id);
      if (!found || !photoDoc(found)) throw new Error("This photo was not found.");
      const row = await restoreRow(ctx, found);
      await patchBoard(ctx, { photoId: args.id });
      const link = await linkCurrentPhoto(ctx, args.id);
      ctx.invalidateQueries();
      return { photo: await photoSummary(ctx, row), link };
    },
  }),

  requestPhotoEdit: defineAction({
    description: "Send one photo-edit request to Muse in the background: Muse reads current photo, edits it and saveMusePhoto shows a new version in Photos; user can also speak in chat.",
    request: z.object({
      id: z.number().int().positive(),
      prompt: z.string().trim().min(1, "Write what to change first").max(500),
    }),
    response: z.object({ ok: z.boolean(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      const doc = row ? photoDoc(row) : null;
      if (!row || !doc) throw new Error("This photo was not found.");
      const db = ctx.db<typeof schema>();
      const pending: PhotoDoc = { ...doc, sunnyRequest: args.prompt, sunnyRequestAt: Date.now(), sunnyStatus: "pending", sunnyError: "" };
      await db.update(schema.drawings).set({ document: JSON.stringify(pending), updatedAt: new Date() })
        .where(eq(schema.drawings.id, args.id));
      const task = await ctx.agent.spawnTask(
        `TalkCanvas (slug: talkcanvas) Photos edit task, photo id=${args.id}, user request: ${args.prompt}.` +
          `First call this space getCurrentPhoto action (arguments {"id": ${args.id}, "includeImage": true}), decode imageBase64 to a local image file and inspect the photo. ` +
          "Edit this photo as requested: use code for deterministic processing such as crop, colour, blur or collage, and an image generation/editing tool with the original as input for generative changes such as removing people, changing background or completing the scene; " +
          "preserve everything not asked to change and do not replace it with an unrelated image. " +
          `On success call saveMusePhoto: sourceId=${args.id}, a short English title, one-sentence note saying what changed, imageBase64 as {"$file": "<edited image file path>"}, and mimeType image/jpeg or image/png as appropriate. ` +
          `If it truly cannot be edited, also call saveMusePhoto with sourceId=${args.id} and one English error explaining why; do not fail silently.`,
        { expectsAction: "saveMusePhoto", dedupeKey: `photo-edit-${args.id}-${Date.now()}` },
      );
      if (!task.ok) {
        const failed: PhotoDoc = { ...pending, sunnyStatus: "failed", sunnyError: "Photo edit task could not be sent. Try again." };
        await db.update(schema.drawings).set({ document: JSON.stringify(failed), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.id));
        ctx.invalidateQueries();
        return { ok: false, status: "failed" };
      }
      ctx.invalidateQueries();
      return { ok: true, status: "pending" };
    },
  }),

  saveMusePhoto: defineAction({
    description: "Write a Muse photo edit back to TalkCanvas with sourceId and imageBase64 optionally $file JPEG/PNG/WebP; new version opens in Photos and original stays. If photo/Sketch link is on it goes to the Photos-selected layer, Background by default, with no confirmation or popup and only selected layer changing; old selected content alone goes to Temporary folder. Off by default leaves Sketch untouched. Failure passes sourceId and one English error for Photos to show.",
    request: z.object({
      sourceId: z.number().int().positive(),
      title: z.string().trim().max(80).optional(),
      note: z.string().trim().max(500).optional(),
      imageBase64: z.string().max(24_000_000).optional(),
      mimeType: photoMimeSchema.optional(),
      width: z.number().int().min(0).max(20000).optional(),
      height: z.number().int().min(0).max(20000).optional(),
      error: z.string().trim().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string(), link: photoLinkResultSchema }),
    async handler(ctx, args) {
      const source = await drawingById(ctx, args.sourceId);
      const sourceDoc = source ? photoDoc(source) : null;
      if (!source || !sourceDoc) throw new Error("Original photo was not found.");
      const db = ctx.db<typeof schema>();
      if (!args.imageBase64) {
        const failed: PhotoDoc = {
          ...sourceDoc, sunnyStatus: "failed",
          sunnyError: args.error?.trim() || "Muse could not edit it this time; original remains. Try different wording.",
        };
        await db.update(schema.drawings).set({ document: JSON.stringify(failed), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.sourceId));
        ctx.invalidateQueries();
        return { id: args.sourceId, status: "failed", link: await quietPhotoLink(ctx) };
      }
      const mimeType = args.mimeType ?? "image/jpeg";
      const now = new Date();
      const doc: PhotoDoc = {
        kind: "photo",
        width: args.width ?? 0, height: args.height ?? 0,
        originalName: sourceDoc.originalName, originalFormat: sourceDoc.originalFormat,
        storedFormat: mimeType === "image/png" ? "PNG" : mimeType === "image/webp" ? "WebP" : "JPEG",
        editLog: [...(sourceDoc.editLog ?? []), sourceDoc.sunnyRequest ? `Muse edit: ${sourceDoc.sunnyRequest}` : "Muse edit"],
        sunnyRequest: sourceDoc.sunnyRequest ?? "", sunnyRequestAt: sourceDoc.sunnyRequestAt, sunnyStatus: "idle", sunnyError: "",
      };
      const [inserted] = await db.insert(schema.drawings)
        .values({
          title: args.title?.trim() || `${source.title} · Muse edited version`.slice(0, 80),
          document: JSON.stringify(doc), origin: "sunny", sourceId: args.sourceId,
          ...(await placeForNewWork(ctx, source)),
          note: args.note?.trim() || null, createdAt: now, updatedAt: now,
        })
        .returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("Edited version could not be saved.");
      await storePhotoImage(ctx, inserted.id, args.imageBase64, mimeType);
      // The source is no longer waiting.
      await db.update(schema.drawings)
        .set({ document: JSON.stringify({ ...sourceDoc, sunnyStatus: "idle", sunnyError: "" }) })
        .where(eq(schema.drawings.id, args.sourceId));
      await patchBoard(ctx, { photoId: inserted.id });
      const link = await linkCurrentPhoto(ctx, inserted.id);
      ctx.invalidateQueries();
      return { id: inserted.id, status: "done", link };
    },
  }),

  getAudioState: defineAction({
    description: "Get the Audio sound list, selected file and voice packs: original recordings/uploads, every processed, generated and found item separate and unoverwritten, with soundKind and processed origin labels; one current selection controls all functions below. voice_packs are independent Audio/Voice files usable after originals are deleted and selected_voice_pack_id is current; choose a pack and requestVoicePackSpeech without extracting each time.",
    request: z.object({}),
    response: z.object({
      current: audioSummarySchema.nullable(), audios: z.array(audioSummarySchema),
      generation_settings: audioGenerationSchema,
      voice_packs: z.array(voicePackSummarySchema),
      selected_voice_pack_id: z.number().nullable(),
    }),
    async handler(ctx) {
      const state = await ensureBoard(ctx);
      const db = ctx.db<typeof schema>();
      // Audio rows only (not the newest 250 drawings of every kind, which
      // could push an older original out of its own list), newest made
      // first so a just-processed or just-generated file is on top.
      const rows = (await db.select().from(schema.drawings)
        .where(and(like(schema.drawings.document, '%"kind":"audio"%'), isNull(schema.drawings.trashedAt)))
        .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id)))
        .filter((r) => audioDoc(r));
      const audios = await Promise.all(rows.map((r) => audioSummary(ctx, r)));
      // Voice pack wherever the user has filed them (they start in the Audio
      // Voice subfolder; moving one to a project folder must not make it
      // vanish from the pack list), only the bin hides a pack.
      const packRows = (await db.select().from(schema.drawings)
        .where(and(like(schema.drawings.document, '%"kind":"voicepack"%'), isNull(schema.drawings.trashedAt)))
        .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id)))
        .filter((r) => voicePackDoc(r));
      const packs = await Promise.all(packRows.map((r) => voicePackSummary(ctx, r)));
      const pickedPack = selectedVoicePackId(state.settings);
      return {
        current: audios.find((a) => a.id === state.audioId) ?? audios[0] ?? null, audios,
        generation_settings: audioGenerationSettings(state.settings),
        voice_packs: packs,
        selected_voice_pack_id: packs.some((v) => v.id === pickedPack) ? pickedPack : packs[0]?.id ?? null,
      };
    },
  }),
  setAudioGenerationSettings: defineAction({
    description: "Remember Audio generation settings: music and sound-effect schemes, multiple allowed and at least one, plus Match selected sound with_recording on by default and optional, shared across devices for later generation.",
    request: audioGenerationSchema.extend({
      music: z.array(z.enum(["melody", "chiptune", "piano", "ambient", "electronic", "orchestral"])).min(1).max(6),
      sfx: z.array(z.enum(["realistic", "retro", "cartoon", "ui", "cinematic"])).min(1).max(5),
    }),
    response: z.object({ generation_settings: audioGenerationSchema }),
    async handler(ctx, args) {
      const state = await ensureBoard(ctx);
      const next = { music: [...new Set(args.music)], sfx: [...new Set(args.sfx)], with_recording: args.with_recording };
      await patchBoard(ctx, { settings: mergedSettings(state.settings, { audioGeneration: next }) });
      ctx.invalidateQueries();
      return { generation_settings: next };
    },
  }),
  getCurrentAudio: defineAction({
    description: "Muse calls this before chat audio processing: no id means selected sound-list file, includeAudio:true adds audioBase64 to decode on the cloud machine for FFmpeg and open-source cutting, joining, mixing, noise reduction, EQ, speed, transcoding, transcription, background removal/vocal separation, pitch changes, or consented own/family voice speech without impersonation. saveMuseAudio adds processed work separately and never overwrites original.",
    request: z.object({ includeAudio: z.boolean().default(false), id: z.number().int().positive().optional() }),
    response: z.object({ audio: audioSummarySchema.nullable(), audioBase64: z.string().nullable(), mimeType: z.string().nullable() }),
    async handler(ctx, args) {
      const state = await ensureBoard(ctx);
      const db = ctx.db<typeof schema>();
      let row = await drawingById(ctx, args.id ?? state.audioId);
      // No pick recorded yet: the list shows its newest file picked, so
      // chat works on that same one rather than on nothing.
      if (args.id == null && (!row || row.trashedAt || !audioDoc(row))) {
        row = (await db.select().from(schema.drawings)
          .where(and(like(schema.drawings.document, '%"kind":"audio"%'), isNull(schema.drawings.trashedAt)))
          .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id)))
          .find((r) => audioDoc(r)) ?? null;
      }
      if (!row || !audioDoc(row)) return { audio: null, audioBase64: null, mimeType: null };
      const [f] = args.includeAudio
        ? await db.select().from(schema.audioFiles).where(eq(schema.audioFiles.audioId, row.id)).limit(1) : [];
      return { audio: await audioSummary(ctx, row), audioBase64: f?.audioBase64 ?? null, mimeType: f?.mimeType ?? null };
    },
  }),
  uploadAudio: defineAction({
    description: "Upload MP3/WAV/M4A/AAC/OGG/FLAC/WebM or record as an original sound-list file and select it; later processing always adds new items and never overwrites original data. Recordings/uploads start in Temporary folder for 7 days by default, permanent only if explicitly moved or favourited.",
    request: z.object({
      title: z.string().trim().min(1).max(80), document: z.string().min(2).max(100_000),
      audioBase64: z.string().min(100).max(90_000_000), mimeType: z.string().max(80),
    }),
    response: z.object({ audio: audioSummarySchema }),
    async handler(ctx, args) {
      const doc: AudioDoc = { ...checkAudioDocument(args.document), soundKind: "original" };
      const db = ctx.db<typeof schema>(); const now = new Date();
      const [ins] = await db.insert(schema.drawings)
        .values({ title: args.title, document: JSON.stringify(doc), folderId: (await ensureTempFolder(ctx)).id, tags: "[]", createdAt: now, updatedAt: now })
        .returning({ id: schema.drawings.id });
      if (!ins) throw new Error("Audio could not be saved. Try again.");
      await storeAudio(ctx, ins.id, doc, args.audioBase64, args.mimeType);
      await patchBoard(ctx, { audioId: ins.id }); ctx.invalidateQueries();
      const row = await drawingById(ctx, ins.id);
      if (!row) throw new Error("Audio could not be saved. Try again.");
      return { audio: await audioSummary(ctx, row) };
    },
  }),
  autosaveAudio: defineAction({
    description: "Save manual Audio edits without overwriting selected file: processed WAV is a new sound-list item labelled with source and action, not automatically selected, while originals and every earlier process remain. Document-only calls update edit state without changing sound.",
    request: z.object({
      id: z.number().int().positive(), document: z.string().min(2).max(100_000),
      label: z.string().trim().max(60).optional(),
      audioBase64: z.string().min(100).max(120_000_000).optional(), mimeType: z.string().max(80).optional(),
    }),
    response: z.object({ id: z.number(), title: z.string(), saved_at: z.string() }),
    async handler(ctx, args) {
      const doc = checkAudioDocument(args.document);
      const row = await drawingById(ctx, args.id);
      const stored = row ? audioDoc(row) : null;
      if (!row || !stored) throw new Error("This audio was not found.");
      const db = ctx.db<typeof schema>(); const now = new Date();
      if (!args.audioBase64 || !args.mimeType) {
        // Editing state only: the sound bytes and their key stay put.
        await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, audioBlobKey: stored.audioBlobKey }), updatedAt: now, trashedAt: null })
          .where(eq(schema.drawings.id, args.id));
        await patchBoard(ctx, { audioId: args.id });
        return { id: args.id, title: row.title, saved_at: now.toISOString() };
      }
      // A manual edit used to overwrite the open file's bytes, so the
      // original recording was gone the first time it was trimmed. Now
      // every edit is its own row in the sound list, like a Muse version.
      const label = args.label?.trim() || "My edit";
      const siblings = await db.select().from(schema.drawings).where(eq(schema.drawings.sourceId, args.id));
      const nth = siblings.filter((r) => audioDoc(r)?.processLabel === label).length + 1;
      const suffix = ` · ${label}${nth > 1 ? ` ${nth}` : ""}`;
      const title = `${row.title.slice(0, Math.max(4, 80 - suffix.length))}${suffix}`;
      const next: AudioDoc = {
        ...doc, soundKind: "processed", derivedFromTitle: row.title, processLabel: label,
        sunnyStatus: "idle", sunnyError: "",
        // The processed file is not itself a scheme generation, so it
        // must not show up in Scheme comparison as another copy of that scheme.
        generationScheme: undefined, generationSchemeLabel: undefined,
        generationPrompt: undefined, generationKind: undefined, generationRecordingId: undefined,
        audioBlobKey: undefined,
      };
      const [ins] = await db.insert(schema.drawings).values({
        title, document: JSON.stringify(next), origin: "user", sourceId: args.id,
        ...(await placeForNewWork(ctx, row)), createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("Processed audio could not be saved; original remains. Try again.");
      await storeAudio(ctx, ins.id, next, args.audioBase64, args.mimeType);
      // The new row is NOT picked for the user: the pick stays on the
      // file that was edited (pinned explicitly, so a stale/null pick
      // can never make the newest row look selected). Tapping the new
      // row's circle is the user's call.
      await patchBoard(ctx, { audioId: args.id }); ctx.invalidateQueries();
      return { id: ins.id, title, saved_at: now.toISOString() };
    },
  }),
  openAudio: defineAction({
    description: "Select this sound-list file, one of many: playback waveform, Muse processing, vocal separation/pitch/voice, manual edits, generation matching and download all act on it. Selecting deleted Temporary trash restores it.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ audio: audioSummarySchema }),
    async handler(ctx, args) {
      const found = await drawingById(ctx, args.id);
      if (!found || !audioDoc(found)) throw new Error("This audio was not found.");
      const row = await restoreRow(ctx, found);
      await patchBoard(ctx, { audioId: args.id }); ctx.invalidateQueries();
      return { audio: await audioSummary(ctx, row) };
    },
  }),
  requestAudioEdit: defineAction({
    description: "Send one audio request to Muse on the cloud machine for cutting/joining, noise reduction, EQ, mixing, speed, transcription, transcoding, video sound, background removal/vocal separation, pitch changes or consented voice extraction/speech. Results are new unselected sound-list items, selected original stays unoverwritten, and chat speech also works.",
    request: z.object({ id: z.number().int().positive(), prompt: z.string().trim().min(1, "Write what processing you want first").max(500) }),
    response: z.object({ ok: z.boolean(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id); const doc = row ? audioDoc(row) : null;
      if (!row || !doc) throw new Error("This audio was not found.");
      const db = ctx.db<typeof schema>();
      const pending: AudioDoc = { ...doc, sunnyRequest: args.prompt, sunnyStatus: "pending", sunnyError: "" };
      await db.update(schema.drawings).set({ document: JSON.stringify(pending), updatedAt: new Date() }).where(eq(schema.drawings.id, args.id));
      const task = await ctx.agent.spawnTask(
        `TalkCanvas (slug: talkcanvas) Audio processing task, audio id=${args.id}, user request: ${args.prompt}.` +
        `First call getCurrentAudio ({"id": ${args.id}, "includeAudio": true}) and decode audioBase64 to a local file on the cloud machine. ` +
        "Use open-source tools on the cloud machine, FFmpeg first for cutting, joining, volume, speed, fades, noise reduction, EQ, mixing and transcoding; use an available speech transcription tool for transcription; for video sound, find the video with getVideoState, combine audio into it and write Video with saveLiveClip while also writing the audio version to Audio. " +
        "Use Demucs or another open-source separation tool for background removal/vocal separation, honestly erroring if it cannot install or run rather than passing off simple filtering; use FFmpeg rubberband or similar for clear pitch changes at the same speed, roughly +4 to 6 semitones and formant adjustment for male to female, reverse for female to male, or the user specified amount. " +
        "Voice extraction/synthesis is only for the user or family when the request explicitly says the voice owner consented; without consent, or for impersonating a real person/celebrity or deception, error and do not do it. If no usable voice synthesis tool exists or recording is too short/noisy, honestly error and never substitute generic or another person voice. Note consented voice synthesis in the result. " +
        "Keep provenance compliant: use tools themselves, do not copy website interfaces or code. Verify playable file and real duration with ffprobe before write-back. Never overwrite the original: saveMuseAudio adds a new unselected sound-list item, selection remains user-controlled, and original data plus every earlier process remain for another approach. " +
        `On success call saveMuseAudio: sourceId=${args.id}, short English title, one-sentence note, audioBase64 as {"$file": "<processed audio path>"}, actual mimeType and duration; for transcription put full text in transcript and include no new audio for transcript-only work, as it shows below Audio processing rather than in the sound list. ` +
        `If it cannot be done, also call saveMuseAudio with sourceId=${args.id} and one English error; do not fail silently.`,
        { expectsAction: "saveMuseAudio", dedupeKey: `audio-edit-${args.id}-${Date.now()}` },
      );
      if (!task.ok) {
        await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...pending, sunnyStatus: "failed", sunnyError: "Processing task could not be sent. Try again." }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.id));
        ctx.invalidateQueries(); return { ok: false, status: "failed" };
      }
      ctx.invalidateQueries(); return { ok: true, status: "pending" };
    },
  }),
  saveMuseAudio: defineAction({
    description: "Write Muse audio processing back with sourceId and audioBase64 optionally $file as a new unselected sound-list item; original data and earlier processes remain unoverwritten. Transcript-only text saves to the transcribed file and shows below processing, not in the list; failure passes one English error.",
    request: z.object({
      sourceId: z.number().int().positive(), title: z.string().trim().max(80).optional(),
      note: z.string().trim().max(500).optional(), audioBase64: z.string().max(120_000_000).optional(),
      mimeType: z.string().max(80).optional(), duration: z.number().min(0).max(86400).optional(),
      storedFormat: z.string().max(20).optional(), transcript: z.string().max(50_000).optional(),
      error: z.string().trim().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const source = await drawingById(ctx, args.sourceId); const sd = source ? audioDoc(source) : null;
      if (!source || !sd) throw new Error("Original audio was not found.");
      const db = ctx.db<typeof schema>();
      if (!args.audioBase64) {
        const next: AudioDoc = args.transcript
          ? { ...sd, transcript: args.transcript, sunnyStatus: "idle", sunnyError: "" }
          : { ...sd, sunnyStatus: "failed", sunnyError: args.error?.trim() || "Muse could not process it this time; original audio remains. Try different wording." };
        await db.update(schema.drawings).set({ document: JSON.stringify(next), updatedAt: new Date() }).where(eq(schema.drawings.id, args.sourceId));
        ctx.invalidateQueries(); return { id: args.sourceId, status: args.transcript ? "done" : "failed" };
      }
      const now = new Date();
      const doc: AudioDoc = {
        kind: "audio", duration: args.duration ?? sd.duration, originalName: sd.originalName,
        originalFormat: sd.originalFormat, storedFormat: args.storedFormat ?? "MP3",
        editLog: [...(sd.editLog ?? []), sd.sunnyRequest ? `Muse processing: ${sd.sunnyRequest}` : "Muse processing"],
        transcript: args.transcript ?? sd.transcript ?? "", sunnyRequest: sd.sunnyRequest ?? "",
        sunnyStatus: "idle", sunnyError: "", sourceNote: sd.sourceNote ?? "",
        soundKind: "processed", derivedFromTitle: source.title,
        processLabel: sd.sunnyRequest ? `Muse processing: ${sd.sunnyRequest}`.slice(0, 120) : "Muse processing",
      };
      const [ins] = await db.insert(schema.drawings).values({
        title: args.title?.trim() || `${source.title} · Muse processed version`.slice(0, 80),
        document: JSON.stringify(doc), origin: "sunny", sourceId: args.sourceId,
        ...(await placeForNewWork(ctx, source)),
        note: args.note?.trim() || null, createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("Processed version could not be saved.");
      await storeAudio(ctx, ins.id, doc, args.audioBase64, args.mimeType ?? "audio/mpeg");
      // A transcript that came back with new audio still belongs to
      // the picked source too: the text area under the processing
      // module reads the picked file, and the new row is not picked.
      await db.update(schema.drawings)
        .set({ document: JSON.stringify({ ...sd, ...(args.transcript ? { transcript: args.transcript } : {}), sunnyStatus: "idle", sunnyError: "" }), updatedAt: new Date() })
        .where(eq(schema.drawings.id, args.sourceId));
      // The new row is NOT picked for the user: whatever they had
      // picked stays picked. Only a pick pointing at nothing usable is
      // pinned back to the source, so the newest row never looks
      // selected by fallback.
      const picked = await drawingById(ctx, (await ensureBoard(ctx)).audioId);
      if (!picked || picked.trashedAt || !audioDoc(picked)) await patchBoard(ctx, { audioId: args.sourceId });
      ctx.invalidateQueries();
      return { id: ins.id, status: "done" };
    },
  }),

  requestGameAudio: defineAction({
    description: "Describe game sound effects or music for Muse to synthesise on the cloud machine or find explicitly free commercial-use audio with source and licence, each result a previewable sound-list item. Settings schemes are music melody, chiptune, piano, ambient, electronic and orchestral, and effects realistic, retro, cartoon, ui and cinematic, multiple allowed and independently generated for Scheme comparison. Omitted schemes use Settings. Match selected sound is on by default and optional: effects, music and free search match selectedId or current file duration, volume and content without changing it or mixing unless described; no playable selection means description alone. New items never overwrite originals or steal selection.",
    request: z.object({
      prompt: z.string().trim().min(1, "Describe the sound you want first").max(500),
      kind: z.enum(["sfx", "music", "free"]),
      schemes: z.array(z.enum(["melody", "chiptune", "piano", "ambient", "electronic", "orchestral", "realistic", "retro", "cartoon", "ui", "cinematic"])).max(6).optional(),
      withRecording: z.boolean().optional(),
      // The one file picked in the sound list; omitted means the board's pick.
      selectedId: z.number().int().positive().optional(),
    }),
    response: z.object({ ok: z.boolean(), id: z.number(), ids: z.array(z.number()), status: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const label = args.kind === "sfx" ? "Game sound effect" : args.kind === "music" ? "Game music" : "Free commercial-use audio";
      // One independent row and task per ticked scheme, so the user hears
      // the same description made different ways and keeps every one of
      // them; free commercial-use stays the single job it always was. No schemes in
      // the call (chat, say) means the ones ticked in the settings sheet.
      const board = await ensureBoard(ctx);
      const stored = audioGenerationSettings(board.settings);
      const chosen: { id: string; label: string; how: string }[] = args.kind === "free" ? []
        : args.kind === "music"
          ? [...new Set((args.schemes ?? []).filter((x): x is MusicScheme => x in MUSIC_SCHEMES).length
              ? (args.schemes ?? []).filter((x): x is MusicScheme => x in MUSIC_SCHEMES) : stored.music)]
              .map((id) => ({ id, ...MUSIC_SCHEMES[id] }))
          : [...new Set((args.schemes ?? []).filter((x): x is SfxScheme => x in SFX_SCHEMES).length
              ? (args.schemes ?? []).filter((x): x is SfxScheme => x in SFX_SCHEMES) : stored.sfx)]
              .map((id) => ({ id, ...SFX_SCHEMES[id] }));
      const schemes: ({ id: string; label: string; how: string } | null)[] = chosen.length ? chosen : [null];
      // Match selected sound (default on): the one file picked in the sound list
      // on top — every function below the list works on that file, so
      // generation goes with it too, never with some other recording the
      // user did not pick. No playable pick means the description alone.
      const pickedRow = await drawingById(ctx, args.selectedId ?? board.audioId);
      const selected = (args.withRecording ?? stored.with_recording)
        && pickedRow && !pickedRow.trashedAt && audioDoc(pickedRow)?.audioBlobKey ? pickedRow : null;
      const recordingHow = selected
        ? `Match selected sound: this Settings option is ticked and the selected sound-list file is id=${selected.id} “${selected.title}”; all functions below act on this file. First call getCurrentAudio ({"id": ${selected.id}, "includeAudio": true) and decode it locally on the cloud machine, genuinely analysing it first: ffprobe duration, FFmpeg astats/ebur128 volume, and available speech transcription to know what is said, or only duration, volume and user description if transcription is unavailable, never inventing content. This must work with the selected sound: music covers its duration or loops, sits below voices and matches mood and tempo; effects match length and volume without masking it; free commercial-use search matches duration and atmosphere. Never change or overwrite the selected file or mix it in unless explicitly described. Note that it was made to match selected “${selected.title}”.`
        : "";
      const place = await placeForNewWork(ctx);
      const ids: number[] = []; let anyOk = false;
      for (const scheme of schemes) {
        const now = new Date();
        const doc: AudioDoc = {
          kind: "audio", duration: 0, editLog: [],
          sunnyRequest: scheme ? `${label} (${scheme.label} scheme): ${args.prompt}` : `${label}: ${args.prompt}`,
          sunnyStatus: "pending", sunnyError: "", sourceNote: "",
          soundKind: args.kind === "free" ? "free" : "generated",
          ...(scheme && args.kind !== "free"
            ? { generationScheme: scheme.id, generationSchemeLabel: scheme.label, generationPrompt: args.prompt, generationKind: args.kind }
            : {}),
          ...(selected ? { generationRecordingId: selected.id } : {}),
        };
        const [ins] = await db.insert(schema.drawings).values({
          title: (scheme ? `${label} (${scheme.label})· ${args.prompt}` : `${label} · ${args.prompt}`).slice(0, 80),
          document: JSON.stringify(doc), origin: "sunny", ...place, createdAt: now, updatedAt: now,
        }).returning({ id: schema.drawings.id });
        if (!ins) throw new Error("Task could not be saved. Try again.");
        ids.push(ins.id);
        const how = args.kind === "free" || !scheme
          ? "Find explicitly free commercial-use audio online (CC0, CC-BY or a site clearly allowing commercial use): open the source page and verify licence text yourself, download a real audio file, and put work name, author, complete source URL copied verbatim without reconstruction or invention, licence name and CC-BY attribution in sourceNote. If licence cannot be verified, file cannot download, or only paid/unclear sources exist, honestly error and never pass off unknown audio as free commercial-use. "
          : `The user selected generation scheme “${scheme.label}” in Settings: ${scheme.how}. This may be one of several schemes generated for the same description for comparison, so genuinely use this scheme voices and method and sound clearly different, never only change the title. Make it on the cloud machine with available open-source audio tools or Python waveform synthesis plus FFmpeg mixing/transcoding; ` +
            (args.kind === "music"
              ? "match described mood, tempo and key; if no duration is given make about 30 seconds that loops, otherwise follow it. Compose the melody yourself, never sample or copy copyrighted music or claim real performance or instrument recording. "
              : "make a short sound fitting the description, natural length usually within a few seconds if unspecified; never sample copyrighted material or claim a real recording. ") +
            `sourceNote says “Synthesised by Muse on the cloud machine with the ${scheme.label} scheme; usable in your game”. Include scheme name “${scheme.label}” in title and describe how it sounds in one note sentence. `;
        const task = await ctx.agent.spawnTask(
          `TalkCanvas (slug: talkcanvas) Audio ${label} task, placeholder audio id=${ins.id}, user description: ${args.prompt}.` + how + recordingHow +
          "Verify playable file and real duration with ffprobe; tiny or silent files do not count. " +
          `On success call saveGameAudio: id=${ins.id}, short English title, one-sentence note saying what sound it is, sourceNote as above, audioBase64 as {"$file": "<audio file path>"}, actual mimeType, duration and storedFormat. ` +
          `If it cannot be made, also call saveGameAudio with id=${ins.id} and one English error explaining why; do not fail silently.`,
          { expectsAction: "saveGameAudio", dedupeKey: `game-audio-${ins.id}` },
        );
        if (task.ok) anyOk = true;
        else await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, sunnyStatus: "failed", sunnyError: "Task could not be sent. Try again." }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, ins.id));
      }
      const first = ids[0];
      if (first == null) throw new Error("Task could not be saved. Try again.");
      // The pick in the list stays where the user put it: the new rows
      // appear in the list and Scheme comparison, and generating again with other
      // schemes still goes with the same selected sound. Only a board
      // with nothing picked opens the first new one.
      const openRow = await drawingById(ctx, board.audioId);
      if (!openRow || openRow.trashedAt || !audioDoc(openRow)) await patchBoard(ctx, { audioId: first });
      ctx.invalidateQueries();
      return { ok: anyOk, id: first, ids, status: anyOk ? "pending" : "failed" };
    },
  }),
  saveGameAudio: defineAction({
    description: "Write generated game audio or licence-checked free commercial-use audio to a sound-list placeholder, audioBase64 optionally $file and sourceNote with source/licence, ready to preview without stealing selection; if the row already has sound, add a new item instead. Failure passes one English error.",
    request: z.object({
      id: z.number().int().positive(), title: z.string().trim().max(80).optional(),
      note: z.string().trim().max(500).optional(), sourceNote: z.string().trim().max(1000).optional(),
      audioBase64: z.string().max(120_000_000).optional(), mimeType: z.string().max(80).optional(),
      duration: z.number().min(0).max(86400).optional(), storedFormat: z.string().max(20).optional(),
      error: z.string().trim().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id); const doc = row ? audioDoc(row) : null;
      if (!row || !doc) throw new Error("This audio was not found.");
      const db = ctx.db<typeof schema>();
      if (!args.audioBase64) {
        // A row that already has a sound keeps it, error or not.
        if (!doc.audioBlobKey) await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, sunnyStatus: "failed", sunnyError: args.error?.trim() || "Could not make it this time. Try another description." }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.id));
        ctx.invalidateQueries(); return { id: args.id, status: "failed" };
      }
      const next: AudioDoc = {
        ...doc, duration: args.duration ?? 0, storedFormat: args.storedFormat ?? "MP3",
        sourceNote: args.sourceNote?.trim() ?? "", sunnyStatus: "idle", sunnyError: "",
        soundKind: doc.soundKind === "free" ? "free" : "generated",
        editLog: [...(doc.editLog ?? []), doc.sunnyRequest ?? "Muse generation"],
      };
      // A scheme generation keeps its scheme in the name whatever title
      // came back, so the comparison rows and the audio list stay tellable apart.
      const wanted = args.title?.trim() || row.title;
      const title = doc.generationSchemeLabel && !wanted.includes(doc.generationSchemeLabel)
        ? `${wanted} (${doc.generationSchemeLabel})`.slice(0, 80) : wanted;
      // Filling the empty placeholder is the normal path; a row that
      // already holds a sound is never overwritten — the new sound
      // becomes its own row in the list.
      let targetId = args.id;
      if (doc.audioBlobKey) {
        const now = new Date();
        const [ins] = await db.insert(schema.drawings).values({
          title, document: JSON.stringify({ ...next, audioBlobKey: undefined }), origin: "sunny",
          ...(await placeForNewWork(ctx, row)), note: args.note?.trim() || row.note,
          createdAt: now, updatedAt: now,
        }).returning({ id: schema.drawings.id });
        if (!ins) throw new Error("New generation could not be saved.");
        targetId = ins.id;
        await storeAudio(ctx, targetId, { ...next, audioBlobKey: undefined }, args.audioBase64, args.mimeType ?? "audio/mpeg");
      } else {
        await db.update(schema.drawings).set({
          title, note: args.note?.trim() || row.note,
          document: JSON.stringify(next), updatedAt: new Date(),
        }).where(eq(schema.drawings.id, args.id));
        await storeAudio(ctx, args.id, next, args.audioBase64, args.mimeType ?? "audio/mpeg");
      }
      if ((await ensureBoard(ctx)).audioId == null) await patchBoard(ctx, { audioId: targetId });
      ctx.invalidateQueries();
      return { id: targetId, status: "done" };
    },
  }),
  createVoicePack: defineAction({
    description: "Extract selected sound into a voice pack file in Assets Audio/Voice, permanent and not Temporary: browser picks clearest speech, cleans it to 24kHz mono and measures pitch in seconds without training, sealing reference, features, optional spoken words and consent. Pack and original are independent, usable after original deletion by choosing it in Audio. Own/family only with consent true, never impersonation or deception. Imported packs also use this.",
    request: z.object({
      name: z.string().trim().min(1, "Name the voice pack first").max(80),
      sourceTitle: z.string().trim().max(80).default(""),
      referenceText: z.string().trim().max(1000).default(""),
      duration: z.number().min(2.5).max(31),
      sampleRate: z.number().int().min(8000).max(48000),
      features: voicePackFeaturesSchema,
      audioBase64: z.string().min(1000).max(4_500_000),
      mimeType: z.string().max(80),
      consent: z.literal(true),
    }),
    response: z.object({ pack: voicePackSummarySchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>(); const now = new Date();
      const folder = await ensureVoicePackFolder(ctx);
      const doc: VoicePackDoc = {
        kind: "voicepack", duration: args.duration, sampleRate: args.sampleRate,
        sourceTitle: args.sourceTitle, referenceText: args.referenceText,
        consentAt: now.toISOString(), features: args.features,
      };
      const [ins] = await db.insert(schema.drawings).values({
        title: args.name, document: JSON.stringify(doc), origin: "user",
        folderId: folder.id, tags: JSON.stringify(["Voice pack"]),
        note: args.sourceTitle ? `Voice pack: from “${args.sourceTitle}”; choose it to speak text even after the original is deleted.` : "Voice pack: choose it to speak text without the original.",
        createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("Voice pack could not be saved. Try again.");
      // The reference clip's bytes live under the pack's own id, exactly
      // like an audio file's, so Assets copy/move/delete carry the voice.
      await storeAudio(ctx, ins.id, doc as unknown as AudioDoc, args.audioBase64, args.mimeType);
      const board = await ensureBoard(ctx);
      await patchBoard(ctx, { settings: mergedSettings(board.settings, { voicePackId: ins.id }) });
      ctx.invalidateQueries();
      const row = await drawingById(ctx, ins.id);
      if (!row) throw new Error("Voice pack could not be saved. Try again.");
      return { pack: await voicePackSummary(ctx, row) };
    },
  }),
  selectVoicePack: defineAction({
    description: "Choose one Audio voice pack, remembered across devices, then enter text without extracting or needing the original. Opening a pack in Assets Audio/Voice selects it and returns to Audio.",
    request: z.object({ id: z.number().int().positive().nullable() }),
    response: z.object({ selected_voice_pack_id: z.number().nullable() }),
    async handler(ctx, args) {
      if (args.id != null) {
        const row = await drawingById(ctx, args.id);
        if (!row || !voicePackDoc(row)) throw new Error("This voice pack was not found.");
        if (row.trashedAt) await restoreRow(ctx, row);
      }
      const board = await ensureBoard(ctx);
      await patchBoard(ctx, { settings: mergedSettings(board.settings, { voicePackId: args.id }) });
      ctx.invalidateQueries();
      return { selected_voice_pack_id: args.id };
    },
  }),
  getVoicePack: defineAction({
    description: "Get a voice pack name, measured pitch features, reference words and consent; includeAudio:true adds sealed 24kHz mono WAV reference audioBase64. Muse decodes it on the cloud machine for genuine zero-shot synthesis, independent of the original.",
    request: z.object({ id: z.number().int().positive(), includeAudio: z.boolean().default(false) }),
    response: z.object({
      pack: voicePackSummarySchema.nullable(),
      audioBase64: z.string().nullable(), mimeType: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row || !voicePackDoc(row)) return { pack: null, audioBase64: null, mimeType: null };
      const [f] = args.includeAudio
        ? await ctx.db<typeof schema>().select().from(schema.audioFiles).where(eq(schema.audioFiles.audioId, row.id)).limit(1) : [];
      return {
        pack: await voicePackSummary(ctx, row),
        audioBase64: f?.audioBase64 ?? null, mimeType: f?.mimeType ?? null,
      };
    },
  }),
  exportVoicePack: defineAction({
    description: "Export a whole voice pack as one downloadable file with reference, features, reference text and consent; Import voice pack in Audio can restore the backup.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      pack: z.object({
        format: z.literal("talkcanvas-voice-pack"), version: z.literal(1),
        name: z.string(), sourceTitle: z.string(), referenceText: z.string(),
        duration: z.number(), sampleRate: z.number(), consentAt: z.string(),
        features: voicePackFeaturesSchema, mimeType: z.string(), audioBase64: z.string(),
      }),
    }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id); const d = row ? voicePackDoc(row) : null;
      if (!row || !d) throw new Error("This voice pack was not found.");
      const [f] = await ctx.db<typeof schema>().select().from(schema.audioFiles)
        .where(eq(schema.audioFiles.audioId, row.id)).limit(1);
      if (!f) throw new Error("This voice pack reference voice is missing and cannot export; make another from sound.");
      return {
        pack: {
          format: "talkcanvas-voice-pack" as const, version: 1 as const,
          name: row.title, sourceTitle: d.sourceTitle, referenceText: d.referenceText,
          duration: d.duration, sampleRate: d.sampleRate, consentAt: d.consentAt,
          features: d.features, mimeType: f.mimeType, audioBase64: f.audioBase64,
        },
      };
    },
  }),
  requestVoicePackSpeech: defineAction({
    description: "Speak text with the selected voice pack without original or re-extraction: Muse uses sealed reference and features with genuine zero-shot synthesis on the cloud machine, result a new unselected sound-list item and pack reusable. Making a pack takes seconds, synthesis is slow especially first tool installation; tool failures are honest and generic pitch-shifted speech never impersonates it. Consented own/family voices only.",
    request: z.object({
      packId: z.number().int().positive(),
      text: z.string().trim().min(1, "Write the text for this voice first").max(500),
    }),
    response: z.object({ ok: z.boolean(), id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const pack = await drawingById(ctx, args.packId);
      const pd = pack ? voicePackDoc(pack) : null;
      if (!pack || !pd || pack.trashedAt) throw new Error("This voice pack was not found. Choose one in Audio first.");
      const db = ctx.db<typeof schema>(); const now = new Date();
      const doc: AudioDoc = {
        kind: "audio", duration: 0, editLog: [],
        sunnyRequest: `Voice pack “${pack.title}” speaks: “${args.text}”`.slice(0, 500),
        sunnyStatus: "pending", sunnyError: "", sourceNote: "",
        soundKind: "generated", voicePackId: pack.id, voicePackName: pack.title,
        spokenText: args.text,
      };
      const [ins] = await db.insert(schema.drawings).values({
        title: `${pack.title} speaks: ${args.text.slice(0, 24)}`.slice(0, 80),
        document: JSON.stringify(doc), origin: "sunny",
        ...(await placeForNewWork(ctx)), createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("Task could not be saved. Try again.");
      const task = await ctx.agent.spawnTask(
        `TalkCanvas (slug: talkcanvas) Audio voice-pack speech task, placeholder audio id=${ins.id}, voice pack id=${pack.id} “${pack.title}”. The user selected this pack in Audio and wants it to speak: “${args.text}”. ` +
        `First call getVoicePack ({"id": ${pack.id}, "includeAudio": true}) and decode sealed reference audioBase64 to a local cloud-machine file (24kHz mono WAV, about ${Math.round(pd.duration)} seconds, the clearest speech cleaned when making the pack; pack also has measured pitch features${pd.referenceText ? `, and reference_text is the user-written reference words` : ", and reference_text is empty; if synthesis needs it, transcribe the reference with an available tool and never invent it"}). The original may be deleted; do not seek it, as the pack reference is the sole basis. ` +
        "This is the user or family voice and the user ticked voice-owner consent when making the pack (pack.consent_at); if text clearly impersonates a real person/celebrity or deceives, such as borrowing money as someone else or a false notice, error and do not do it. " +
        "Synthesis must use a genuine zero-shot voice cloning open-source tool with the reference: first reuse any existing cloud-machine environment such as ~/workspace/talkcanvas-voice-tools, which is why later speech is much faster; otherwise check memory and disk and install one that genuinely supports the text language, such as F5-TTS, CosyVoice or OpenVoice, in ~/workspace/talkcanvas-voice-tools for reuse. First installation and model download may take a while; do not switch to a fake because it is slow. " +
        "Never pitch-shift or EQ generic fixed-voice synthesis such as edge-tts, Piper or espeak to impersonate this pack, or use another person sound. If tools cannot install, model cannot download, memory is insufficient, or reference is too noisy/short, honestly error with what was tried and where it stopped, making clear it is a cloud-machine issue and the pack remains for retry. " +
        "For long text synthesise by sentence and join naturally with FFmpeg; speak the user text verbatim without changes or introduction. Verify playable, real-duration, non-silent file with ffprobe. Note consented voice-pack synthesis and tool used. " +
        `On success call saveVoicePackSpeech: id=${ins.id}, one-sentence note, audioBase64 as {"$file": "<spoken audio path>"}, actual mimeType, duration and storedFormat. ` +
        `If it cannot be made, also call saveVoicePackSpeech with id=${ins.id} and one English error explaining why; do not fail silently.`,
        { expectsAction: "saveVoicePackSpeech", dedupeKey: `voice-pack-speech-${ins.id}` },
      );
      if (!task.ok) {
        await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, sunnyStatus: "failed", sunnyError: "The speech task was not sent. The voice pack is still here; please try again." }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, ins.id));
        ctx.invalidateQueries(); return { ok: false, id: ins.id, status: "failed" };
      }
      ctx.invalidateQueries(); return { ok: true, id: ins.id, status: "pending" };
    },
  }),
  saveVoicePackSpeech: defineAction({
    description: "Write Muse voice-pack speech to the sound-list placeholder, audioBase64 optionally $file and note naming consented synthesis and tool, ready to preview without changing selection or pack; existing sound gets a new item instead. Failure passes one English error and pack remains for retry.",
    request: z.object({
      id: z.number().int().positive(), title: z.string().trim().max(80).optional(),
      note: z.string().trim().max(500).optional(), audioBase64: z.string().max(120_000_000).optional(),
      mimeType: z.string().max(80).optional(), duration: z.number().min(0).max(86400).optional(),
      storedFormat: z.string().max(20).optional(), error: z.string().trim().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id); const doc = row ? audioDoc(row) : null;
      if (!row || !doc) throw new Error("This audio was not found.");
      const db = ctx.db<typeof schema>();
      if (!args.audioBase64) {
        if (!doc.audioBlobKey) await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, sunnyStatus: "failed", sunnyError: args.error?.trim() || "Could not speak it this time; voice pack remains for another try." }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.id));
        ctx.invalidateQueries(); return { id: args.id, status: "failed" };
      }
      const next: AudioDoc = {
        ...doc, duration: args.duration ?? 0, storedFormat: args.storedFormat ?? "MP3",
        sourceNote: doc.voicePackName ? `Voice pack “${doc.voicePackName}” synthesis (own/family voice, owner consented)` : "",
        sunnyStatus: "idle", sunnyError: "", soundKind: "generated",
        editLog: [...(doc.editLog ?? []), doc.sunnyRequest ?? "Voice pack speech"],
      };
      let targetId = args.id;
      if (doc.audioBlobKey) {
        const now = new Date();
        const [ins] = await db.insert(schema.drawings).values({
          title: args.title?.trim() || row.title,
          document: JSON.stringify({ ...next, audioBlobKey: undefined }), origin: "sunny",
          ...(await placeForNewWork(ctx, row)), note: args.note?.trim() || row.note,
          createdAt: now, updatedAt: now,
        }).returning({ id: schema.drawings.id });
        if (!ins) throw new Error("Spoken audio could not be saved.");
        targetId = ins.id;
        await storeAudio(ctx, targetId, { ...next, audioBlobKey: undefined }, args.audioBase64, args.mimeType ?? "audio/mpeg");
      } else {
        await db.update(schema.drawings).set({
          title: args.title?.trim() || row.title, note: args.note?.trim() || row.note,
          document: JSON.stringify(next), updatedAt: new Date(),
        }).where(eq(schema.drawings.id, args.id));
        await storeAudio(ctx, args.id, next, args.audioBase64, args.mimeType ?? "audio/mpeg");
      }
      ctx.invalidateQueries();
      return { id: targetId, status: "done" };
    },
  }),
  saveLiveFrame: defineAction({
    description: "Save a Live Video frame every 1.5 seconds to Temporary folder in Assets, deleted after 7 days by default, keeping latest 100 or about 150 seconds with frame 101 removing oldest and favourites exempt; not a continuous stream.",
    request: z.object({
      imageBase64: z.string().min(100).max(6_000_000), mimeType: z.enum(["image/jpeg", "image/png"]),
      title: z.string().trim().min(1).max(80).optional(),
      width: z.number().int().min(0).max(20000).optional(), height: z.number().int().min(0).max(20000).optional(),
    }),
    response: z.object({
      captured_at: z.string(), count: z.number(), deleted_ids: z.array(z.number()),
      frame: z.object({
        id: z.number(), title: z.string(), captured_at: z.string(), imageUrl: z.string().nullable(),
        width: z.number(), height: z.number(), favorite: z.boolean(),
      }),
    }),
    async handler(ctx, args) {
      await adoptLegacyLiveFrame(ctx);
      const db = ctx.db<typeof schema>(); const now = new Date();
      const temp = await ensureTempFolder(ctx);
      const [ins] = await db.insert(schema.drawings).values({
        title: args.title ?? "live frame",
        document: JSON.stringify({ kind: "liveframe", width: args.width ?? 0, height: args.height ?? 0 }),
        folderId: temp.id, tags: "[]", createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("This frame could not be saved.");
      await storePhotoImage(ctx, ins.id, args.imageBase64, args.mimeType);
      // Rolling window: the 101st frame pushes the oldest out.
      const { rows, deleted } = await pruneLiveFrames(ctx);
      const row = await drawingById(ctx, ins.id);
      return {
        captured_at: now.toISOString(), count: rows.length, deleted_ids: deleted,
        frame: {
          id: ins.id, title: args.title ?? "live frame", captured_at: now.toISOString(),
          imageUrl: row?.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
          width: args.width ?? 0, height: args.height ?? 0, favorite: false,
        },
      };
    },
  }),
  listLiveFrames: defineAction({
    description: "List Live Video recent frames in Temporary folder, every 1.5 seconds, at most latest 100/about 150 seconds and 7 days by default, oldest to newest with id, number, from_newest where 1 is latest, captured_at and preview. Muse identifies frames here then getLiveFrameImages to actually view them, including third from end or a timestamp.",
    request: z.object({}),
    response: z.object({
      frames: z.array(liveFrameSchema), count: z.number(),
      limit: z.number(), retention_days: z.number(),
    }),
    async handler(ctx) {
      await adoptLegacyLiveFrame(ctx);
      const { rows } = await pruneLiveFrames(ctx);
      return {
        frames: await liveFrameSummaries(ctx, rows), count: rows.length,
        limit: LIVE_FRAME_LIMIT, retention_days: (await ensureTempFolder(ctx)).retentionDays,
      };
    },
  }),
  getLiveFrameImages: defineAction({
    description: "Get real Live Video frame images for Muse discussion, at most 10 ids identified by listLiveFrames time or position, each imageBase64 to decode and view; rolled-away ids are missing_ids and must be reported honestly, never substituted.",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(10) }),
    response: z.object({
      frames: z.array(z.object({
        id: z.number(), title: z.string(), captured_at: z.string(),
        imageBase64: z.string(), mimeType: z.string(),
      })),
      missing_ids: z.array(z.number()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const frames = []; const missing: number[] = [];
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        const [image] = row && liveFrameDoc(row)
          ? await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, id)).limit(1)
          : [];
        if (!row || !image) { missing.push(id); continue; }
        frames.push({
          id, title: row.title, captured_at: row.createdAt.toISOString(),
          imageBase64: image.imageBase64, mimeType: image.mimeType,
        });
      }
      return { frames, missing_ids: missing };
    },
  }),
  getLiveFrame: defineAction({
    description: "Read latest Live Video frame for analysis such as plant identification; includeImage:true adds imageBase64 to decode and view. It is the latest of 1.5-second frames/latest 100, not continuous, so note captured_at. Earlier frames use listLiveFrames and getLiveFrameImages.",
    request: z.object({ includeImage: z.boolean().default(true) }),
    response: z.object({
      id: z.number().nullable(), imageBase64: z.string().nullable(),
      mimeType: z.string().nullable(), captured_at: z.string().nullable(), count: z.number(),
    }),
    async handler(ctx, args) {
      await adoptLegacyLiveFrame(ctx);
      const { rows } = await pruneLiveFrames(ctx);
      const latest = rows[rows.length - 1];
      if (!latest) return { id: null, imageBase64: null, mimeType: null, captured_at: null, count: 0 };
      const [image] = await ctx.db<typeof schema>().select().from(schema.photoImages)
        .where(eq(schema.photoImages.photoId, latest.id)).limit(1);
      return {
        id: latest.id, imageBase64: args.includeImage ? image?.imageBase64 ?? null : null,
        mimeType: image?.mimeType ?? null, captured_at: latest.createdAt.toISOString(), count: rows.length,
      };
    },
  }),
  openLiveFrameInPhoto: defineAction({
    description: "Put one of the latest 100 Live Video frames into Photos: board selection or chat id, fromNewest where 1 is latest, number from oldest, or latest by default. Copy as an independent Temporary photo for 7 days by default so rolling deletion does not affect it; missing frames honestly error.",
    request: z.object({
      id: z.number().int().positive().optional(),
      fromNewest: z.number().int().min(1).max(500).optional(),
      number: z.number().int().min(1).max(500).optional(),
    }),
    response: z.object({ photo: photoSummarySchema, frame_id: z.number(), captured_at: z.string(), link: photoLinkResultSchema }),
    async handler(ctx, args) {
      await adoptLegacyLiveFrame(ctx);
      const { rows } = await pruneLiveFrames(ctx);
      const frame = args.id != null
        ? (await drawingById(ctx, args.id)) ?? undefined
        : args.fromNewest != null ? rows[rows.length - args.fromNewest]
        : args.number != null ? rows[args.number - 1]
        : rows[rows.length - 1];
      if (!frame || !liveFrameDoc(frame)) {
        throw new Error(rows.length
          ? `This frame is gone: only the latest ${rows.length} frames are kept (at most 100), and earlier ones were replaced.`
          : "No live frames yet. Tap Start capture in Live Video first.");
      }
      const db = ctx.db<typeof schema>();
      const [image] = await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, frame.id)).limit(1);
      if (!image) throw new Error("This frame image was not kept. Try another frame.");
      const doc = liveFrameDoc(frame);
      const now = new Date();
      const photoDocNew: PhotoDoc = {
        kind: "photo", width: doc?.width ?? 0, height: doc?.height ?? 0,
        originalName: frame.title, originalFormat: "Live Video frames",
        storedFormat: image.mimeType === "image/png" ? "PNG" : "JPEG",
        editLog: [`Frame selected from Live Video: ${frame.title}`], sunnyStatus: "idle",
      };
      const [ins] = await db.insert(schema.drawings).values({
        title: `${frame.title} · photo`.slice(0, 80), document: JSON.stringify(photoDocNew),
        sourceId: frame.id, folderId: (await ensureTempFolder(ctx)).id, tags: "[]",
        createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("This frame was not put into Photos. Please try again.");
      await storePhotoImage(ctx, ins.id, image.imageBase64, image.mimeType);
      await patchBoard(ctx, { photoId: ins.id });
      const link = await linkCurrentPhoto(ctx, ins.id);
      ctx.invalidateQueries();
      const row = await drawingById(ctx, ins.id);
      if (!row) throw new Error("This frame was not put into Photos. Please try again.");
      return { photo: await photoSummary(ctx, row), frame_id: frame.id, captured_at: frame.createdAt.toISOString(), link };
    },
  }),
  saveLiveClip: defineAction({
    description: "Save a short Live Video clip or Muse combined sound video into Video and Assets for playback and prominent download, in Temporary folder for 7 days by default with favourites kept.",
    request: z.object({
      title: z.string().trim().min(1).max(80), videoBase64: z.string().min(100).max(160_000_000),
      mimeType: z.string().max(80), posterBase64: z.string().max(6_000_000).optional(),
      prompt: z.string().max(500).optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>(); const now = new Date();
      const [ins] = await db.insert(schema.drawings).values({
        title: args.title,
        document: JSON.stringify({ kind: "video", prompt: args.prompt ?? "Live Video capture", status: "done", sourceTitle: "Live Video" }),
        ...(await placeForNewWork(ctx)), createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("Video could not be saved. Try again.");
      const ext = args.mimeType.includes("mp4") ? "mp4" : "webm";
      const key = `videos/${ins.id}.${ext}`;
      await ctx.blobs.put(key, base64ToBytes(args.videoBase64), { contentType: args.mimeType });
      let posterKey: string | null = null;
      if (args.posterBase64) {
        posterKey = `videos/${ins.id}-poster.jpg`;
        await ctx.blobs.put(posterKey, base64ToBytes(args.posterBase64), { contentType: "image/jpeg" });
      }
      await db.update(schema.drawings).set({
        document: JSON.stringify({ kind: "video", prompt: args.prompt ?? "Live Video capture", status: "done", sourceTitle: "Live Video", videoBlobKey: key }),
        ...(posterKey ? { imageBlobKey: posterKey } : {}),
      }).where(eq(schema.drawings.id, ins.id));
      ctx.invalidateQueries();
      return { id: ins.id };
    },
  }),

  deleteDrawing: defineAction({
    description: "Delete one work in any area/type into Temporary trash whole and marked deleted, disappearing from its area; recoverable, movable or favouritable for 7 days by default from deletion before daily automatic deletion. Return actual retention days for the interface.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), retention_days: z.number() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (row) await trashRow(ctx, row);
      ctx.invalidateQueries();
      return { ok: Boolean(row), retention_days: (await ensureTempFolder(ctx)).retentionDays };
    },
  }),
} satisfies ActionsModule;
