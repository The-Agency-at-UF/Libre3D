# Testing & Verification Guide

Libre3D has a Vitest unit suite for its scene-graph and transform logic and for the accounts → gallery → cloud-scenes pipeline (sign-in, the scene API, saving, loading, migrations). The UI, the Three.js viewport, and export are still tested manually. This guide covers how to run the unit suite, plus checklists for different types of changes to ensure you don't break existing features.

---

## Automated Unit Tests

Run from the repo root:

```bash
pnpm test
```

That runs `vitest run` in `apps/editor` once and exits non-zero on any failure. Other useful invocations:

```bash
pnpm --filter editor exec vitest
```

Watch mode — re-runs affected tests as you save.

```bash
pnpm --filter editor exec vitest run src/utils/entityTransforms.test.ts
```

Runs a single test file.

**What's covered** (test files sit next to the module, named `<module>.test.ts`):

| Module | What the tests check |
| --- | --- |
| `scene/entityIndex.ts` | `getChildren`, `getDescendantIds`, `getAncestorIds` (including cycle guards); `filterMoveRoots` drops descendants of already-selected nodes; `canReparentEntities` rejects moving a node into itself or its own subtree and enforces the imported-model boundary |
| `components/inspector/inspectedSelection.ts` | `inspectSelection` lists the selected entities in scene order and skips unknown ids; reaches the shapes inside selected groups only when nothing else is selected; returns the same result while neither array is replaced, and keeps the selected entity objects when another entity changes (what the inspector's shallow comparison relies on) |
| `utils/entityTransforms.ts` | `getEntityWorldMatrix` composes the parent chain root-down; `solveLocalFromWorld` round-trips — reparenting under a different transformed parent leaves the world matrix unchanged (hand-picked cases plus 200 seeded random chains) |
| `utils/pruneImportHierarchy.ts` | `pruneImportNodes` drops dead leaves, collapses single-child wrappers into their child without moving it in world space, and never removes the root, mesh nodes, bones, or multi-child groups |
| `utils/authSession.ts` | `sanitizeReturnTo` keeps sign-in redirects same-site (`//evil`, `/evil`, the callback); the PKCE redirect (S256 challenge of the stored verifier); code redemption (state check, Cognito errors, once under StrictMode); token refresh shared between callers, signing out only on a rejected refresh; sign-out clearing the session and unsaved scene edits |
| `utils/navigation.ts` | `getPostSignInPath` keeps a deep link through sign-in and sends anything else to the gallery; `landingPathFor`; `shareUrlFor`; `navigate` / `subscribeToLocation` |
| `utils/apiFetch.ts`, `utils/verifyAuth.ts` | Bearer token on `/api/*` only, `ApiAuthError` when signed out or rejected; the server takes the user ID from the verified token's `sub`, 401s bad tokens, fails closed (503) without config, and caches one verifier per pool/client |
| `utils/awsConfig.ts` | `getAwsClients` reuses its clients while the settings stay the same and makes new ones for another region, role, or key; local keys never start a role session; S3 and DynamoDB share one role session (fake OIDC → STS exchange); every URL presigned over three hours still has at least 15 minutes of session left; a failed exchange is tried again |
| `utils/awsSceneHandler.ts` | Every `/api/scenes` route against in-memory DynamoDB/S3 (`testing/fakeAws.ts`): validation, revisions, 409 on a stale save, one document object per scene, delete sweeping its prefix, and one user never reaching another's scene. The editing lock: claiming a free, own, or lapsed lock (60 s lease), 423 while another session holds it, take-over, release only by the holder, a save refused (423) unless its session holds the lock and renewing the lease, 409 for a save from a tab older than the lock. Imported assets: uploads signed only for the lock holder and only for hashes S3 lacks (size, type, and checksum as signed headers; an object not matching its address counts as missing), malformed requests and files over 100 MB refused, downloads limited to the scene's recorded `assetHashes`, a save naming a missing asset refused (422) and checked only for new assets, assets kept when a scene is deleted. Thumbnails: lock holder only (renews the lease, leaves the revision), JPEG only and up to 256 kB, listed as presigned GETs, not left behind by a scene deleted meanwhile, swept with the scene; sounds: an audio upload signed as plain bytes for the lock holder only (423 for another tab, 404 for another user), over 5 MB refused with 413 naming the limit (a model that size is fine), a save naming a missing sound refused with 422, a scene whose sounds add up to over 20 MB refused with 413, and another user's sound unreachable |
| `utils/awsPublishHandler.ts` | `POST /api/publish` against in-memory DynamoDB/S3: sign-in required; a copy of the saved document under a publish ID made on the first publish, kept on the scene's row, and reused after, with the owner, source scene and asset hashes; what's published stays until published again; a never-saved scene refused (409) without an ID; a client-sent publish ID ignored; another user's or a missing scene 404; a published row someone else owns refused (409), its document untouched; an older GLB publish's GLB removed; no editing lock needed. The public `GET /api/scene/:id`: the document and a presigned GET per asset from the owner's copies, with `Cache-Control: no-store`, only for hashes the row lists; a GLB-era row 410; bad IDs 404. Deleting a published scene takes its row and document (or old GLB) down (never someone else's), and a failed takedown keeps the scene to retry; a published scene with a sound lists a presigned GET for it |
| `utils/sceneDocument.ts` | The document round-trips through JSON (states and events included), never shares vectors with the store, opens a v1 document as a scene without states and a v2 document as it was, keeps a state's trim, puts damaged events into shape, saves only shown states that still exist, refuses newer schema versions, rejects malformed documents; a v3 document opens with the environment light off, keeping one it already has; a v5 or v6 document opens with nothing changed by v6 or v7; a document with every trigger (and a key event's key) round-trips; a document with every action type and a state's `fov` round-trips; a v5, v6 or v7 document's effects are dropped, a current one's kept |
| `animation/easing.ts` | The curves start at 0 and end at 1, match known values of CSS's ease, ease-in, ease-out, ease-in-out, and never go backwards; out-of-range times clamp; an unknown easing is linear |
| `animation/transitions.ts` | `sampleTransition`: steps in order with their own durations and easings, the delay, loop counts and infinite loops (the same an hour in), restart and ping-pong (the way back, each way counting as a run), every Delay Repeat option with both cycles, zero-length loops not hanging, bad numbers as zero; `previewTiming`; `transitionLength` (a bad duration as 0), `scrubTiming` dropping Delay, Loop, and Cycle, `sampleTransitionAt` landing on the right step and eased amount by progress, clamping (NaN as 0), and a sequence that takes no time at its end |
| `animation/events.ts` | New events and transitions (Base to the first state, or none picked), `transitionProblem` (missing target, foreign or missing state, Current only in row 1), the events using a state, dropping removed objects' events and actions (keeping emptied events), copies for duplicates (the copy moved through its own states, new IDs, nothing shared), `normalizeEvents` dropping and filling in damaged data; `normalizeEvents` keeping every known trigger (the dropdown offering all seven) and a string `key`, dropping an unknown trigger or a non-string key; `hasSoundActions` only for an event that plays a picked sound |
| `animation/sceneRuntime.ts` | Start puts row 1 on before the first frame; an infinite ping-pong bob; holding where a transition ended; Base filling in what a state doesn't set; rotation per Euler angle (+360° spins once, +270° goes three quarters); clicks reaching the nearest ancestor with a Mouse Down event; each pointer trigger firing only its own events through the ancestor rule, and a hover or release whose owner is gone skipped; `fire` as the one way in (a pointer trigger on an object as `click`, the nearest owner through a parent cycle, Start without an object, nothing for an unknown object) and the set of triggers a scene uses; nothing to click in a scene with only Start events; a second click mid-move not jumping (whatever row 1 is), and replaying after it finished; Current; `place`; skipping missing targets, states, and owners and damaged events without throwing; a path writing itself on (hidden before the first frame, its trim interpolated), and no trim for objects without one; Key Down and Key Up firing only events whose key matches, whatever the pointer is on, separately from each other, every object listening for one key, never an event with no key (nor through `fire`), and a key event whose owner is gone skipped; Scroll: progress 0 put on before the first frame (Delay ignored), paced by step durations and retraced exactly going back, not moved by `tick`, one progress driving every Scroll event, out-of-range and NaN clamped, nothing written for an unchanged progress, the newest writer winning against a click (the next scroll change taking the object back), never fired through `fire`, Current in row 1 read as Base, a path's trim scrubbed, and missing targets, states, and owners skipped, and no Scroll events reported for a scene without them; a scene camera's field of view interpolated with its transform through a transition and following scroll progress both ways, and never given to an object that isn't a camera; effects: an event's transition run and its Open Link handed to `onEffect` once, inside the trigger (Start events' too), none for bad data (an empty link, no sound picked), an unsafe link opening nothing while its event's transition still runs, and Play carrying on without a host or past one that throws |
| `animation/objectStates.ts`, `animation/reparentStates.ts` | `resolveState` (Base, a state's values on top, copies out); "State N" naming and order; `unwrapRotation` (past 180°, whole turns, past 90° on Y without the X/Z flip); dropping removed objects' states; copies for duplicates (new IDs, moved with the copy); which state an object is shown in (`getViewedState`, Base for a gone or foreign state, pruning); `reparentStates` keeping a state in place in the world, setting only what it set, keeping a whole turn; a path's trim in its pose (the state's over its own, none for other objects) and kept through copying (0 included), duplicating, and reparenting; a scene camera's field of view in its pose (the state's over the lens, none for other objects), snapshotted by a new state, and kept through copying, duplicating, and reparenting |
| `utils/sceneAutosave.ts` | The 2 s debounce and 10 s cap, one save in flight (also across two autosavers of one scene), backoff retries, stopping on conflict/deletion/lost session/lost lock (423), offline waiting, `flush`, `dispose`; saving only after the document's uploads land, upload progress, a refused uploads request, retrying a failed upload, re-uploading after a 422, not retrying a missing or damaged asset (fake timers) |
| `utils/sceneAssets.ts` | SHA-256 test vectors, the base64 form S3 takes, telling hashes from older IDs, finding a scene's assets in malformed input, a picture used only in a material asset; sounds: each Sound action's audio found once, after the models and pictures, none for a sound not picked, malformed animation data never throwing, entities alone still working, and an entities array where the scene belongs finding nothing |
| `scene/materialAssets.ts` | `layersOf`: the asset wins, a missing or damaged asset falls back to the object's own layers, an object without layers gets none; `resolveEntities` keeps unchanged objects the same (so the sync skips them) and gives a new object only to an edited asset's users; copies get new layer IDs; naming; which objects may use an asset |
| `store/useEditorStore.ts` (`useEditorStore.materials.test.ts`) | Each asset action as one undo step: create (new, or from an object), rename, apply (own layers replaced; not on imported meshes), edits through any user changing every user and nothing else, a batch over several users changing the asset once, detach with new layer IDs, delete detaching users with one undo restoring all, a duplicate sharing the asset, nothing in view only, save and reload |
| `components/inspector/materialRows.ts` | `ownersFor`: an object's own stack, one owner for objects on one asset, a missing asset's fallback, Displace only when every user is a primitive; `rowsFor` over owners |
| `utils/assetTransfers.ts` | `AssetUploader`: only unconfirmed hashes, once; batches of 100; at most 3 at once; progress; retrying only what failed; an asset missing everywhere. `AssetDownloader`: only what's missing, hash-checked, unavailable or failed ones reported, one download per hash for concurrent callers, progress; a sound uploaded as audio, once, however many actions use it |
| `utils/sceneLock.ts` | Renewing every 20 s while held and retrying every 10 s while held elsewhere, new revisions reported, failed requests changing nothing, stopping on a deleted scene or lost session, checking when the tab is shown again or restored from the back/forward cache, take-over (after a claim still out), a refused save counting as lost; releasing on `pagehide` only when nothing is unsaved; `releaseWhenSaved` waiting for the last saves (even one queued behind another), called off by `cancelRelease` (fake timers) |
| `utils/sceneThumbnails.ts` | `ThumbnailScheduler`: a picture right after the first save, later saves within the minute folded into one more, another after an upload a save overtook, none during preview, retrying on the next save after a failure, stopping on 423/404, nothing after `dispose` (fake timers) |
| `utils/editorSession.ts` | One random session ID per page |
| `utils/guestScene.ts` | Nothing kept → the default scene; what's kept comes back as a versioned scene document; only the latest is kept; unreadable data starts over; a newer build's document is refused; a full or blocked storage is reported, not thrown |
| `utils/sceneCache.ts`, `utils/sceneLibrary.ts` | Unsaved edits per user and scene, another user's never loaded; `resolveSceneToOpen`; the client's requests (saves carry the session ID; claiming, taking over, and releasing the lock; thumbnails sent as base64) and `SceneApiError`; the gallery's list waiting for a save in flight |
| `store/useEditorStore.ts` | The persist v17 migration (only the preferences kept from an older blob, its scene and stray keys dropped, written back on load); `loadScene` (defaults deep-merged, personal camera kept, undo history cleared); a scene coming back unchanged from store → document → JSON → store; read-only mode (every content-changing action dropped whole, selection/camera/preferences and viewing a state still allowed, `loadScene` still works, undo history cleared, not persisted); undo steps recorded only for changes undo restores (never for the camera, which undo leaves where it is); object states (add/rename/remove/set/reset to Base, undo, each object kept in its state when deselected, Base for an undone or removed state, `loadScene` opening a scene in its saved states, transform edits sent to each object's state or Base in one step, and states kept right through removing, duplicating, grouping, and ungrouping objects); events (add/update/remove with undo, blocked in view only, other objects' actions dropped and restored with a deleted object in one step, copies for duplicates, a group's dropped on ungroup, kept through save and reload, the ▶ preview flag cleared by Play and `loadScene`); paths (the Add menu's sample path, `updatePathStrokes` with undo and ignoring a radius of 0, for several paths in one step and nothing else, stroke and trim blocked in view only, trim edits sent to the shown state or Base, a duplicate's own copy of the path, a path and its Hidden state kept through save and reload, `addShape` (the pen's: turned, flat, filled from both sides, selected) / `updatePath` with undo and blocked in view only, `addImportedPaths` making one path or a group of "Path N"s in one undo step, selected, with the pen put down, and nothing for no paths or in view only); the pen tool's state (no undo step and not saved; off in Play, during ▶, while view only, and in a newly opened scene, and not turning on then); shapes: imported in their fill colour and numbered apart from paths, Convert to Path in place (ID, place, material and states kept; extra strokes next to it; one undo step; nothing in view only), extrusion and bevel for several in one step, outlines replaced flat, kept through save and reload; image planes (`addImagePlane`: named after the file, selected, unlit and shown from both sides with the picture as a Base Color layer whose texture `collectAssetRefs` finds, blended only when the picture has see-through pixels, one undo step that puts the pen down, nothing in view only, kept through save and reload); a new scene lit by the environment, an old one as saved; `addEvent`/`updateEvent` taking item B's triggers and such an event surviving a save and a reload (schema 6); a key event's key set one undo step per key and kept through a save and a reload; scroll settings: one value changed through `updateSceneSettings` keeping every other setting in one undo step, blocked in view only, kept through save and reload, an old scene without them opening with the defaults; the sound button's settings: `updateSceneSettings({ audioButton: { visible: false } })` keeping its position and every other setting, and an old scene getting the default; a Sound action's audio among the saved document's assets; scene cameras: added at the personal camera's place looking at its target with its lens and copies of its vectors, the factory's defaults, `updateSceneCameras` on one or several in one undo step leaving other objects alone, a non-positive value ignored, refused in view only, a duplicate's lens its own, save and reload, and deleting one dropping its states, its events, and other objects' actions on it in one step that one undo brings back; looking through one (C6): picked like a profile with nothing else changed, deleting the active one falling back to the personal camera and one undo looking through it again, no deleting while view only, kept through save and reload (an ID naming nothing opening as the personal camera), Field of View going to the shown state and the rest of the lens to the camera in one undo step; the scene's Play setting (C7): one value changed keeping the others and every other setting in one undo step, unset in a new scene, refused in view only, kept through save and reload, and an old scene with only its camera's setting playing as before |
| `utils/exportScene.ts` | The editor's userData left out of the GLB and given back afterwards (also when the export fails); a path shown in a state exported in Base (whole tube and both caps) and left in its state; a path trimmed in Base exported as only its drawn part, its tube put back; a path that draws nothing in Base left out; a clearcoat written as `KHR_materials_clearcoat`; a scene camera written as no glTF camera and no node, its frustum left out and shown again afterwards, and one holding an object kept as the plain node that places it |
| `viewport/ObjectManager.ts` | Physical stays a standard material without a clearcoat, becomes a physical one with it and stays physical when it goes back to 0; an imported material's own clearcoat left alone by a layer without one; no coat for other lighting models; an image as an unlit, double-sided plane the picture's shape, its texture loaded by hash |
| `viewport/ObjectManager.ts` (`ObjectManager.sync.test.ts`) | A sync applies only the entity that changed, and nothing when nothing did; what must not be skipped: a posed object (and a posed path's trim) goes back to Base, the gizmo's object keeps a drag's transform and is put back afterwards, a lock inherited from a group follows the group's lock, a reparent, and a removed parent, a light in a moved group is aimed again, a texture that couldn't be had is asked for again. Without the editor's helpers (the viewer), no outline, light helper, camera frustum, or error box is built for any kind of object, and with them each is. A scene camera: an empty object placed by its transform with an editor-only frustum that carries no entity ID; an unchanged camera not applied again; a new field of view, near, far, or projection redrawing the frustum on the same object (the old geometry disposed); removal disposing its geometry and material; a camera missing its lens drawn with the default one; a posed field of view redrawing the frustum when next rendered and an entity sync putting it back to the lens; a looked-through camera's frustum neither rendered nor picked. Then a skipping manager against one that applies every entity each time, through 400 random edits, poses, and drags (four seeds): the two scenes stay the same |
| `components/hierarchy/hierarchyRows.ts` | A search shows matches (by name or type) and their ancestors; the tree flattened top to bottom; collapsed branches left out; which rows have children and are expanded; an only child at its parent's indent; a single root at depth 0; every branch expanded while searching |
| `components/hierarchy/hierarchyDrop.ts` | The place among a parent's children with the dragged rows left out; a drop onto a row from its middle half, before it from the top quarter, as first child from the bottom quarter of an expanded branch; after the last row of a subtree, the pointer's indent picks the level (the row's own, each ancestor's, clamped at both ends); a row that isn't on show gives no target |
| `viewport/PlayCamera.ts` | Settings filled and clamped; starts at the scene camera without changing it; Fixed stays; Soft Orbit turns towards the pointer up to its range (less up and down), eases, and settles back; reduce motion keeps it and Auto-Rotate still but not drags; Orbit turns a full height drag once and never over the top; Auto-Rotate at its speed; following a scene camera: Fixed whatever the setting, its world transform and posed field of view taken each frame, orthographic for an orthographic camera (as tall as its size, as wide as the canvas), and a profile's camera unchanged without one |
| `animation/actions.ts` | `normalizeAction` keeping each type with its fields filled in (Open Link opening in a new tab by default, Sound's volume clamped to 0–1, its mode play unless stop) and dropping an unknown type, a built-in property name (`toString`) or a non-action; `cloneAction` sharing nothing (a transition's steps included); `createAction` per type (a transition of the owner); `actionTargetId`; `actionEffect` (none for a transition, an empty URL or no sound picked); the add menu offering Transition and Open Link; an Open Link's effect only for a safe link, normalized |
| `animation/links.ts` | http, https and mailto links allowed and normalized; `javascript:` (mixed case, leading whitespace), `data:`, `file:`, `vbscript:`, `blob:` and `ftp:` refused; empty, relative and unparseable links refused; `linkProblem`; `withHttps` only for a bare domain or `host:port` |
| `viewport/sceneAudio.ts` | With a fake AudioContext: no context until a sound plays or an unmute; muted at start (master gain 0) yet a sound played while muted still starts, through its volume then the master; unmute resumes and ramps the master to 1 over 150 ms, mute ramps to 0; starting unmuted when the session left it so; the loop flag; a replay restarting; stop stopping only that sound; each sound decoded once; a play overtaken by a stop while loading dropped; a missing or undecodable sound reported without throwing; dispose stopping every sound and closing the context, nothing playing after |
| `viewport/playEffects.ts` | A link opened as the action says, always with `noopener,noreferrer`; every link in a new tab with `alwaysNewTab`; `onOpenLink` called instead of opening; a Sound effect reaching the audio's play or stop and the audio disposed with the effects; sounds dropped for a scene without audio |
| `animation/keys.ts` | Letters, digits, and numpad digits named by the character; Space, the arrows, punctuation, and Shift named readably; an unknown code shown as itself; Escape, Ctrl, and Cmd refused with a reason, every other key allowed |
| `viewport/playInput.ts` | Listeners added and removed in pairs, the cursor cleared on detach; moves cost one pick on the next frame and none after; no pointer without a Mouse Down owner, and none after the pointer leaves; a left press fires Mouse Down and another button, the host's `shouldIgnore`, or a miss fires nothing; no hover pick for a scene without pointer triggers; nothing while nothing is playing, and the cursor Play left dropped; no cursor element; a release fires Mouse Up on what is under the pointer under the same rules as a press; the pointer shows over an owner of any pointer trigger; Mouse Hover fires once on entry, not per frame or move, not between two parts of one owner, again after leaving to nothing or leaving the canvas, afresh after a Stop, and never in a scene without it; Key Down and Key Up for the scene's keys with auto-repeat ignored (but still claimed from the page); every other key, and the scene's own with Ctrl or Cmd held, left alone; a key typed into an input, textarea, select, or editable element left to it; key listeners on the given `keyTarget` only while a scene with key events plays, and removed on detach |
| `viewport/SceneViewer.ts`, `viewport/publishedSceneSource.ts` | The viewer's fallback settings and camera are `scene/defaults.ts`'s; stored settings and the active camera (with its Play setting) win; a published scene's assets downloaded by hash through its URLs (nothing for an unknown hash or a failed download); derived layers kept in memory, and a derived texture kept in memory and loaded back without a download; no wireframe, nothing saved; the viewer's scene built without the grid; the scroll settings read over the defaults, a stored value winning; the sound button's settings over the defaults; a published scene's sounds downloaded through the share link's URLs; a scene camera picked resolved as the active camera, the profile values reported then the personal camera's; the Play setting the scene's over its camera's, its camera's in a scene from before it, the default with neither |
| `viewport/PlayCamera.ts` (`resolveScenePlay.test.ts`) | The scene's Play setting over the active profile's; the profile's for a scene without one; the defaults with neither; a partial or damaged setting filled and clamped |
| `viewport/scrollProgress.ts` | Easing jumps without smoothing, closes 10% of the gap in a 60 fps frame and reaches the target, eases the same at 30 and 120 fps, never overshoots either way or after a long frame, doesn't move on a zero or bad frame time; scroll progress as the share of the range scrolled, clamped (overscroll), 0 for a scroller that can't scroll |
| `viewport/pickEntity.ts` | A click passing through what a hidden group holds, and through a locked object except in Play; a line hit from the same few pixels away at any distance or zoom |
| `viewport/CameraManager.ts` | The orthographic view drawing the floor behind the camera, and a ray hitting an object there; whatever the profile's clip distances; the perspective near plane left alone |
| `viewport/viewZoom.ts` | The zoom percentage by distance in perspective and by the camera's zoom in orthographic, kept between 10% and 500% |
| `viewport/sceneCameraObject.ts` | A perspective frustum drawn to its fixed depth and as wide as its field of view at 16:9, looking down -Z; stopping at a nearer far distance; the near plane drawn; an orthographic box its real size with the up-triangle above it; a click on the frustum picks the camera, and Play's picking skips it; no gizmo without the editor's helpers |
| `scene/activeCamera.ts` | A profile ID resolves to the profile; a scene camera's ID to the entity and its lens (a damaged lens filled with the defaults); an unknown ID, a deleted camera, or a non-camera entity to the personal camera; the default camera for a document with no profiles; only cameras found as scene cameras |
| `viewport/sceneCameraView.ts` | A perspective camera put at the scene camera's world pose with its lens; an orthographic camera zoomed to its size, keeping its own frustum; the projection recomputed only when the lens changed |
| `viewport/postProcessing.ts` | Which effects the chain holds and in what order (none for a new scene, none with the master switch off); exposure off with the master switch; an amount as a share; the panel's numbers passed through, bloom scaled by its amount, depth of field's blur and range, pixelation's and aberration's units, values kept inside what the maths can take. The drawing itself is checked by eye, not by a test |
| `viewport/editorOverlay.ts` | Only the editor's objects and what is under them are drawn (an outline without the object it is on; nothing hidden on another layer), without clearing or the background; the scene, camera and renderer are left as they were, also when the render throws |
| What the viewer imports (`viewport/runtimeBoundary.test.ts`) | Walks the imports from `SceneViewer.ts` and `ObjectManager.ts`, skipping `import type`: they never reach the store, React, the editor's UI, the importer and exporter modules, or this browser's asset storage, and none of their files touches a `window` global |
| `utils/importAudio.ts` | MP3, OGG, M4A and WAV taken (WAV flagged as large), other formats refused; over 5 MB refused; a scene going over 20 MB of sounds refused; sizes shown in KB under a megabyte; an imported file kept under its content hash, nothing kept for a refused one |
| `utils/sceneFile.ts` | `.libre3d` round trip (name, document, asset bytes); GLB-like layout (magic, version, length, 4-byte chunks); no binary chunk without assets; older documents migrate, newer documents or containers refused; not-a-scene, cut-short, tampered asset, out-of-range or non-hash assets refused; unknown chunks skipped; a file opens as a new scene's unsaved edits; file names and the extension; a Sound action's audio bytes round-trip and the action still names its sound |
| `utils/materialLayers.ts` | An imported material's clearcoat read into its lighting layer, 0 for one without; `isJpeg` telling a JPEG from other images by its first bytes |
| `utils/imagePlane.ts` | The plane's size from the picture's aspect (longer side 2 units, square for a damaged aspect); flat in XY and centred; V flipped so the picture's top row is at the top; finding a pixel that isn't fully opaque |
| `utils/depthGizmo.ts` | The Depth gizmo's handles along the axis; where a ray passes the axis; far turning the axis; near and stops kept in range; a radial layer's spread circles (around the origin at the distance asked for, flat on XZ, upright through the axis and the far handle, standing on x for an axis straight up, filling the caller's buffer) |
| `paths/pathGeometry.ts` | `buildPathCurve` (handles relative to their points, closing back to the first point, nothing to draw for fewer than two points or no length, the sample path's two half circles); `clonePath`; segment counts and their limits; `trimToRings` (snapping, clamping, a start past the end drawing nothing); `drawRangeFor` matching how `TubeGeometry` lays out its index buffer; `hasCaps`; round and flat caps' rims landing exactly on the tube's ring vertices at both ends and mid-path, pointing out of the tube, with the tube's normals |
| `paths/pathEditing.ts` | The axis nearest the view (world or a path's own) and the plane through a point; where the cursor's ray meets it (none behind the camera); appending, moving and dragging out points (mirrored, back to a corner at no length) without changing the path passed in; handle mirroring (opposite at its own length, the moved one's when it has none, untouched by a handle of no length) and Alt breaking it; deleting (neighbours keep their handles, a closed path under three points opens); inserting on a segment without changing the curve, on a straight segment, and on a closed path's last segment; smooth ↔ corner (auto handles, open ends, a broken corner lined up); which handles show for a picked point; the nearest point on screen and the place on the curve under the cursor |
| `paths/svgImport.ts` | Lines with no handles; quadratics as the same curve; cubics kept; arcs (quarter, half the other way round, three quarters of a turned ellipse, full circle, small clockwise) within 0.03 % of the true ellipse, a cubic per quarter turn, with ends exactly on it; `ellipseSweep` matching `EllipseCurve`; Y flipped up; the longer side scaled to 4 and the drawing centred; each path's origin at its own centre; bounds measured by the curve, not its handles; every segment's end kept; a Z closing with a straight segment, an end merged into its start (with a Z, and a circle without one), a one-segment loop halved; zero-length segments dropped; smooth vs corner; radius from `stroke-width` (and its minimum); stroked-and-filled as strokes; filled shapes as shapes with their holes, fill colour (names, #rgb, rgb(), black when unreadable), at least three points per outline, in drawing order with paths, outlines enclosing nothing dropped; hidden or unpainted shapes and empty drawings giving nothing |
| `paths/shapeGeometry.ts` | The fill covering the outline minus its holes, each region filled; flat in XY, or extruded centred on Z = 0, the bevel growing the outline; nothing for an outline under three points; outlines counted, replaced and removed by index (an outline's holes going with it) |
| `paths/centerLine.ts` | A straight stroke followed along its middle from its left end with few points; a curve within a fraction of its width; a ring as one closed path; two crossing strokes straight through the crossing; a self-crossing loop as one stroke; a tail continuing into a loop as one stroke; a stroke ending on another, the other kept whole; a sharp turn as a corner point; a bar's middle and half-width from its outline (square ends without extra branches); a ring with a hole; each region's strokes, left to right; empty input |
| `paths/PathMesh.ts` | Drawn in full with both caps; `setTrim` changing only the draw range and the caps; nothing drawn or clickable at zero length; raycasts hitting only the drawn part; `rebuild` disposing the old geometry and keeping the trim; the caps sharing a replaced material; an empty path; `createTrimmedGeometry` |

**What's not covered**: React components and hooks (including `useSceneAutosave`'s local-copy writes, `useOpenScene`'s loading and asset downloads, and `useSceneLock`'s switching between editing and viewing; see the two-tab and imported-assets checklists below), the browser transfers themselves (`putAsset`'s XHR, `fetchAssetBlob`) and OPFS/IndexedDB, `SceneManager`/`CameraManager`/`ObjectManager`, most store actions, export/publish, and anything that needs a DOM or WebGL. Keep using the checklists below for those.

**Tests marked "expected fail"** in the output are intentional. They use `it.fails` to pin down a known limitation (a TRS transform can't represent shear, so a rotated child under a non-uniformly scaled parent drifts slightly). If one of them starts *failing*, the limitation has been fixed — remove the `.fails`.

**Writing a new test**: the suite runs in Node, with no DOM library. Build fixture data with a local factory (see `makeEntity` in `entityIndex.test.ts`), and compare transforms as matrices within a tolerance rather than exact Euler values.

- **Browser modules** (anything using `localStorage`, `sessionStorage`, `window`, `document`, `navigator`): install `stubBrowserGlobals()` from `src/testing/browserStubs.ts` in `beforeEach` and `vi.unstubAllGlobals()` in `afterEach`. Modules that read storage as they load (`authSession.ts`, the store) must be imported after that: `vi.resetModules()` then `await import(...)`.
- **Server handlers**: mock `./awsConfig.js` so `getAwsClients` hands out `FakeDynamoDB` / `FakeS3` from `src/testing/fakeAws.ts`, and `./verifyAuth.js` to choose the caller. The fakes evaluate condition and update expressions, so add support there when a handler starts using a new one.
- **The store**: allowed for persistence and `loadScene` (see `useEditorStore.test.ts`), loaded fresh per test as above. Keep the viewport (WebGL) out.
- **Timers**: `vi.useFakeTimers()` and `vi.advanceTimersByTimeAsync` (see `sceneAutosave.test.ts`).

---

## Before You Start

1. Run `pnpm build` — ensures TypeScript has no errors (this also type-checks the test files)
2. Run `pnpm test` — the unit suite should pass
3. Run `pnpm dev` — start the dev server
4. Open Chrome DevTools (F12) — watch for console errors
5. Keep the browser refreshed during testing

---

## Smoke Test Checklist (All Changes)

Run this quick smoke test after ANY change to catch obvious regressions:

- [ ] **Dev server starts** (`pnpm dev` shows no build errors)
- [ ] **App loads** (page renders, no blank screen)
- [ ] **Scene loads** (cube and light visible in viewport)
- [ ] **No console errors** (DevTools console is clean)
- [ ] **Can click to select** (click cube, it highlights in hierarchy)
- [ ] **Can undo/redo** (Ctrl+Z and Ctrl+Shift+Z work)
- [ ] **Persistence works** (close tab, reopen — scene is restored)

**Time**: 2 minutes

---

## Feature-Specific Tests

### New Entity Type (Cube, Cone, Cylinder, etc.)

**In addition to smoke test**:

- [ ] **Can add shape** ("Add Shape" button works, shape appears)
- [ ] **Shape is selectable** (click it, appears in hierarchy)
- [ ] **Transform gizmo works** (drag to move, rotate, scale)
- [ ] **Color updates** (inspect panel shows correct color)
- [ ] **Can rename** (right-click in hierarchy, rename works)
- [ ] **Can delete** (select, press Delete, shape disappears)
- [ ] **Appears in hierarchy** (tree shows shape name)
- [ ] **Persists** (reload page, shape still there)
- [ ] **Exports correctly** (Export GLB includes shape)
- [ ] **Undo/redo work** (create shape → Ctrl+Z removes it → Ctrl+Shift+Z restores)
- [ ] **Material layers work** (can add/remove/edit layers in inspector; not for objects without a material: groups, lights, cameras)

**For a scene camera, also**: Add Camera puts it at the current view with a frustum; the frustum follows Field of View, Near, Far, and Projection (each drag one undo step); a state moves it; it's hidden in Play, and absent from the exported `.glb` and the gallery thumbnail; the personal camera is never in the hierarchy; the Camera panel is disabled while view only.

**Time**: 5 minutes

---

### New Inspector Panel (Transform, Scene, Camera, etc.)

**In addition to smoke test**:

- [ ] **Panel appears** (visible in right sidebar)
- [ ] **Can open/close** (click to expand/collapse)
- [ ] **Can change values** (click input, type value, updates applied)
- [ ] **Multi-select works** (select 2 objects with different values → shows "mixed")
- [ ] **Changes persist** (reload page, panel state remembered)
- [ ] **Affects 3D scene** (change background color → viewport changes)
- [ ] **Undo/redo work** (change value → Ctrl+Z reverts → Ctrl+Shift+Z reapplies)
- [ ] **No conflicts** (other panels still work correctly)

**Time**: 3-5 minutes

---

### Viewport Changes (Gizmo, Camera, Selection)

**In addition to smoke test**:

- [ ] **Single selection works** (click object, only that one selected)
- [ ] **Multi-select works** (Shift+click adds to selection)
- [ ] **Gizmo appears** (when object selected, gizmo visible)
- [ ] **Move/rotate/scale work** (drag each gizmo mode)
- [ ] **World/local space toggle works** (E key or button, gizmo behavior changes)
- [ ] **Camera panning works** (middle mouse drag or space+drag)
- [ ] **Zoom works** (scroll wheel, +/- buttons)
- [ ] **Projection toggle works** (Perspective ↔ Orthographic)
- [ ] **Grid visibility toggle works** (Show/hide grid from Scene Panel)
- [ ] **Wireframe mode works** (toggle from Scene Panel)

**Time**: 5 minutes

---

### Store & Persistence Changes

**In addition to smoke test**:

- [ ] **State updates** (add entity → count increases)
- [ ] **Mutations don't cause errors** (TypeScript strict mode passes)
- [ ] **Autosave runs** (the header under the scene name goes Saving… → Saved about 2 s after an edit)
- [ ] **Ctrl+S shows a note** that work saves automatically, or that it isn't saving (offline, view only), and never the browser's save dialog; also in a text field and in Play
- [ ] **Persistence survives reload** (close tab completely, reopen the scene → state restored)
- [ ] **Undo/redo work** (every action creates a checkpoint)
- [ ] **No duplicate undo steps** (one action = one undo step)
- [ ] **Old state migrates** (if you bumped version, new fields have defaults)

**Time**: 3-5 minutes

---

### Guest Mode (`/try`)

Signed out (or in a private window).

- [ ] **Landing page** has "Try it without an account" under Sign in, and it opens `/try`
- [ ] **Header** says "Guest scene · Saved in this browser · Sign in"; the back button goes to `/`
- [ ] **No Share anywhere** (top-right buttons are Play and Export; the Export dialog has only Export Asset) and no account or Sign Out in the menu
- [ ] **Kept in this browser** (edit, reload: the edit is still there; DevTools → Network shows no `/api/` requests)
- [ ] **Imported models** (import a .glb: it appears, survives a reload, nothing uploads)
- [ ] **Play and Export** work (preview, Download .glb / .libre3d)
- [ ] **Share link**: Share → Publish, then open the link signed out: the scene plays as in Play (Start events, the camera's Play setting, Mouse Down clicks), with its imported models and pictures; a later edit shows only after publishing again
- [ ] **Play camera**: Export → Play settings' Movement sets how Play moves the camera (Fixed, Soft Orbit follows the pointer and settles back, Orbit drags, Auto-Rotate turns); Stop puts the editor's camera back exactly, and Play never autosaves a camera change
- [ ] **New Scene** asks, then starts over from the default scene
- [ ] **Signed in**, `/try` still works and its link says "Your scenes"

**Time**: 5 minutes

---

### Scene Lock (Two Tabs)

Open the same scene in two tabs of one browser (or two browsers signed in as the same user).

**In addition to smoke test**:

- [ ] **Second tab is view only** (banner "View only" with Take over editing, header says View only, Frame/Scene/Transform/Materials panels disabled, no gizmo, hierarchy toggles and context-menu edits disabled)
- [ ] **Edits are refused there** (Delete, Ctrl+D, Ctrl+Z, dropping a .glb or .svg do nothing; selecting and orbiting still work)
- [ ] **View follows the editing tab** (edit in the first tab; the second shows it within ~10 s, keeping its camera and selection)
- [ ] **Back to the gallery releases it** (the second tab can edit within ~10 s)
- [ ] **Closing the tab releases it** (within ~10 s; at worst ~60 s when the release can't be sent)
- [ ] **Reloading the editing tab keeps editing** (it releases on the way out and claims again; with unsaved edits it opens View only until Take over or ≤60 s)
- [ ] **Take over editing** (the second tab can edit at once; the first shows View only as soon as it's looked at, or within 20 s)
- [ ] **A forced save from the view-only tab is refused** (from the console: `(await import("/src/utils/sceneLibrary.ts")).saveScene(id, doc, revision)` rejects with status 423)

**Time**: 5 minutes

---

### Imported Assets (Cloud)

Use a GLB with textures. "Clean storage" means another browser or profile, or clearing the site's storage in DevTools (Application → Storage → Clear site data), which removes everything else this browser keeps for the site too.

**In addition to smoke test**:

- [ ] **Import uploads before saving** (the header goes Uploading… N% → Saved; the objects appear under `users/<sub>/assets/<hash>` in S3)
- [ ] **Opens elsewhere** (clean storage: "Downloading the scene's models and textures…", then the model and textures appear)
- [ ] **Nothing uploads twice** (the same GLB again, here or in another scene: no `assets/uploads` request, or one answered with no uploads)
- [ ] **A failed download offers a way out** (block `amazonaws.com` in DevTools → Network: Try again works once unblocked; Open without them shows the scene with the model empty, and saving keeps it)
- [ ] **View only never uploads** (second tab: no `assets/uploads` requests while it follows the first tab's import; a forced `requestAssetUploads` from the console is refused with 423)
- [ ] **Too large is refused at import** (a .glb over 100 MB)
- [ ] **Offline during an upload** (the header says offline; the save resumes when back online)
- [ ] **A sound uploads before saving** (a Sound action's Upload a sound… with an MP3: Uploading… → Saved; the object appears under `users/<sub>/assets/<hash>`)
- [ ] **The same sound uploads once** (in a second action or scene: nothing uploaded)
- [ ] **Sound limits** (a 6 MB file is refused at import with a message; a WAV shows the size note; a scene past 20 MB of sounds is refused)
- [ ] **Sounds open elsewhere and in files** (clean storage downloads it with the scene; a `.libre3d` export opened again keeps the action's sound; a published scene's `GET /api/scene/:id` lists its URL)
- [ ] **A guest scene keeps its sound locally** (`/try`: survives a reload, no `/api/` requests)

**Time**: 10 minutes

---

### Export/Publish Features

**In addition to smoke test**:

- [ ] **Export button works** (Export Asset tab opens)
- [ ] **GLB export works** (download button → file downloads)
- [ ] **GLB contains all entities** (open in viewer, all objects present)
- [ ] **Transforms preserved** (positions, rotations, scales match)
- [ ] **Materials preserved** (colors, lighting layers visible)
- [ ] **Share button works** (Share Scene tab opens, publish happens)
- [ ] **Share link valid** (copy URL, visit /v/:id signed out, scene loads in viewer)
- [ ] **Republishing keeps the link** (reopen the scene: the share link is shown and the button says Update Published Scene; publish again, same link, new content)
- [ ] **Gallery** shows the scene's thumbnail (taken after a save, at most once a minute) and a Published badge; its menu's Copy share link copies the `/v/` link
- [ ] **Deleting a published scene** warns that its link stops working, then the link shows an error

**Time**: 5-10 minutes (requires AWS credentials)

---

## WebGL & Performance Checks

### Console Warnings

Open Chrome DevTools Console (F12). After loading the app, you should see:

**Expected**: Clean console (no errors, maybe some informational logs)

**Watch for**:
- ❌ Red error messages (something broke)
- ❌ "WebGL error" messages (rendering issue)
- ❌ "Material not found" (geometry missing material)
- ⚠️ Orange warnings (non-critical, but check if related to your change)

### Performance

- [ ] **FPS stable** (turn on FPS Panel in Viewport Settings, check FPS — should be 60 with no lag)
- [ ] **No stuttering** (smooth camera panning, no frame drops)
- [ ] **Large scene performant** (add 50+ entities, still interactive)
- [ ] **Memory doesn't leak** (open DevTools Performance, record for 30s, memory stable)

### Browser Compatibility

Test in:
- [ ] Chrome/Chromium (primary)
- [ ] Firefox (secondary)
- [ ] Safari (if accessible)

**Look for**: Rendering differences, WebGL errors, performance issues

---

## Regression Testing Checklist

After making ANY change, run these tests to ensure you didn't break existing features:

### Basic Operations
- [ ] Add cube, sphere, torus, plane
- [ ] Drag a file over the editor: the drop overlay shows (3D Model, Vector, Image, Libre3D Scene) and goes when the drag leaves the window; a `.glb`, `.svg` or `.png` dropped on a sidebar is imported, not opened by the browser
- [ ] Export → Download Scene saves `<name>.libre3d`; dropping it on the editor, or Upload scene in the gallery, opens it as a new scene (in `/try`: replaces the scene after asking) with its imported models and pictures
- [ ] Add directional light
- [ ] Select, rename, delete entities
- [ ] Undo/redo work
- [ ] Scene persists after reload
- [ ] Messages and questions (delete a scene, rename, start over, an unsupported import) open the in-app dialog, never the browser's; it follows the theme, and Escape cancels

### Transforms
- [ ] Translate entities (move with gizmo)
- [ ] Rotate entities (rotate with gizmo)
- [ ] Scale entities (scale with gizmo)
- [ ] World vs Local space toggle works
- [ ] Multi-select transform works

### Hierarchy
- [ ] Visibility toggle works (eye icon)
- [ ] Lock/unlock works (lock icon)
- [ ] Reparent via drag-and-drop (if implemented)
- [ ] Group entities (Ctrl+G)
- [ ] Ungroup entities (if implemented)
- [ ] Search/filter in hierarchy

### Settings
- [ ] Background color changes
- [ ] Grid visibility toggle
- [ ] Wireframe toggle
- [ ] Fog enable/disable
- [ ] Light intensity adjust
- [ ] All settings persist
- [ ] Dragging any slider (Scene, Materials, Path) updates as it moves and is one Ctrl+Z, back to the value before the drag; Ctrl+Z works with the slider still focused

### Camera
- [ ] Add/delete camera profiles
- [ ] Switch between profiles
- [ ] Adjust FOV (perspective)
- [ ] Adjust zoom (orthographic)
- [ ] Projection toggle works
- [ ] Pan/rotate camera

### Export
- [ ] Export GLB downloads
- [ ] Scene URL share works
- [ ] Play mode preview works: no grid, gizmos, light helpers or selection outline; objects shown in a state appear in Base; orbit works; Delete and Ctrl+Z do nothing; Stop brings back the selection, gizmo, and picked states

### Events
- [ ] A cube with a state "Up" and a Start event (Base → Up, 1 s, Ease In Out, Loop Infinite, Ping Pong) bobs in Play
- [ ] A sphere with a state "Big" and a Mouse Down event (Current → Big, 0.3 s) grows when clicked in Play; a second click mid-grow carries on without a jump; the cursor is a pointer over it
- [ ] A cube with a Mouse Hover event (Current → Big, 0.3 s): in Play, moving onto it grows it once; sliding around on it doesn't retrigger; leaving and returning does; the cursor is a pointer over it; on an imported model, hovering any part fires it once
- [ ] A sphere with a Mouse Up event: press elsewhere and release on the sphere fires it; press on the sphere and release off it doesn't
- [ ] The trigger dropdown offers Start, Mouse Down, Mouse Up, Mouse Hover, Key Down, Key Up; a tab running an older build refuses the scene (schema 6) rather than stripping its events
- [ ] A cube with a Key Down event on Space (Base → Up): a new one's row says "Pick a key" with a warning; the Key field captures Space, Escape during capture cancels without closing the panel, Ctrl is refused with its reason, Ctrl+Z puts the previous key back. In Play, Space moves it once, holding Space doesn't retrigger, other keys do nothing; a Key Up event on another object fires on release
- [ ] While editing, Space is still the pan modifier and fires nothing; in Play, Delete and Ctrl+Z do nothing, Ctrl + / Ctrl − still zoom, and Escape stops
- [ ] On `/v/`, keys work without clicking the canvas first, and a scene using the arrows doesn't scroll the page on them
- [ ] A cube with states A and B and a Scroll event Base → A → B (1 s, then 3 s): the Edit Event panel hides Delay, Delay Repeat, Loop, Cycle, and Current, and switching the trigger away and back keeps their values; ▶ plays it once through by time. In Play the scrubber appears beside Stop; dragging it moves the cube through both steps, the second three times as long, and dragging back retraces with no jump at either end; a new Play starts at 0; with the scrubber focused, Escape still stops; a scene without Scroll events shows no scrubber
- [ ] A Mouse Down transition on the same cube: clicking mid-scrub takes it from where it is, and the next scrub takes it back
- [ ] The Scene panel shows Scroll Length % and Smooth Scrolling only while the scene has a Scroll event; a drag is one undo step; disabled in a view-only tab. With smoothing on, the Play scrubber eases; off, it follows exactly
- [ ] Published, on `/v/`: the canvas stays pinned while the page scrolls; three screens of scrolling play the whole transition and scrolling back reverses it; Scroll Length 600% plus **Update Published Scene** doubles it; trackpad, wheel, scrollbar drag, Space, Page Down, Home, End all scrub; clicks and hover still work while pinned; a published scene without a Scroll event doesn't scroll and looks as before
- [ ] A Start event playing a looping sound and a Mouse Down event that stops it and plays a short one: Play shows the mute button (Unmute) and nothing is heard; Unmute fades the loop in already running; Mute fades it out; a click on the object stops the loop and plays the short sound; Tab reaches the button and Space or Enter toggles it; the next Play starts as last left this session
- [ ] A scene without Sound actions: no mute button, and no AudioContext is made; twenty Play/Stop cycles of a scene with sound leave no context open (no "too many AudioContexts" warning)
- [ ] The Scene panel's Sound Button switch (only for a scene with sound): off hides the button in Play and on `/v/` (after Update Published Scene), with the note that the scene stays muted
- [ ] Published, on `/v/`: the mute button sits bottom-right over the pinned canvas, starts muted, and unmutes as in Play; Chrome, Firefox and Safari
- [ ] Stop puts every object back where it was; reload keeps the events
- [ ] The Edit Event panel: changing the trigger, target, a row's state, a duration (Enter), an easing, adding and removing rows, Delay, Delay Repeat, Loop (None, Infinite, Count), and Cycle; each change is one Ctrl+Z
- [ ] ▶ plays one transition in the viewport (no gizmo meanwhile) and puts the object back; an edit stops it
- [ ] Deleting an object another object's event moves removes just that action; Play still runs; one Ctrl+Z brings both back
- [ ] Deleting a state an event uses asks first; the event then shows "Pick a state" and a warning
- [ ] In a view-only tab: events and the panel show but can't be changed; ▶ and Play work

### Paths
- [ ] Add Shape → + Path adds a round tube in a wave, with round ends, the path icon in the hierarchy, and a Path panel (Radius, Caps, Trim Start, Trim End)
- [ ] Dragging Trim End shortens it from its end with a round tip and no visible seam; the selection outline stays the whole path's box; one Ctrl+Z puts it back
- [ ] Radius and Caps (Flat) change the tube at once; clicking a trimmed-away part doesn't select it
- [ ] With a dark physical material, a state "Hidden" set to Trim End 0 (marker and "Reset to Base" show), and a Start event Hidden → Base, 2 s, Ease In Out: Play shows nothing at first, then writes the path on with a round tip; Stop puts it back in the state it's shown in; reload keeps all of it
- [ ] Export GLB with the path shown in Hidden gives the whole tube

### Pen tool
- [ ] P (or the Pen button) shows the badge and a dot under the cursor (gone off the canvas, while orbiting, with Alt or Space held); in front view, clicks make corners exactly where the dot was and press-drag makes a smooth point with mirrored handles, the shape filling as it goes; a line previews the next segment, and the dot grows on the first or last point
- [ ] Ctrl+Z while drawing takes back the last point (one point per step); Backspace does too, and after the first point leaves nothing behind
- [ ] Clicking the first point closes the shape's outline; Enter, Escape or clicking the last point finishes it (closing it, or removing a shape of under 3 points) in the last point's undo step, and the pen stays on; Convert to Path makes a tube of it; Escape again, W/E/R or a transform button puts it down
- [ ] Alt-drag orbits and Space-drag pans while drawing, without placing points
- [ ] Double-click the path (or Enter with it selected) shows its points; dragging a point or a handle moves it across the view; a smooth point's other handle turns with it; Alt-drag on a handle moves it alone (the point becomes a corner)
- [ ] Double-clicking a point switches it between smooth and corner; clicking the curve adds a point there without changing its shape; Delete removes the picked point
- [ ] The picked point gets the move gizmo; orbit and drag its Z arrow to pull it forward, or type its Z in the Path panel's Point row
- [ ] Shift-click adds or removes points; a drag away from the points boxes them (Shift-drag adds to the picked ones), and a click there drops them; dragging a picked point moves them all, the gizmo moves them all, Delete removes them all, and Point Type sets them all
- [ ] Each of those is one Ctrl+Z, and Ctrl+Shift+Z steps forward again; Escape, Enter or a double-click away from the points ends editing and the path's gizmo comes back; a click or drag anywhere else in the viewport (the path's fill, another object, empty space) stays in editing
- [ ] With the path shown in a moved state, its points show on the moved path; editing them changes Base too
- [ ] Play and a view-only tab turn the pen off; the Pen button is disabled in view only

### SVG import
- [ ] Dropping an `.svg` drawn as one single-line stroke (Figma: a vector with a stroke and no fill) adds one path named after the file, centred and about 4 units wide, the right way up, as thick (relative to the word) as the stroke was; one Ctrl+Z removes it
- [ ] An `.svg` with several strokes (and lines, curves, arcs, circles, rects) adds a group named after the file with "Path 1", "Path 2", …; closed shapes have no caps
- [ ] + → Import... takes `.svg` too; the imported path trims, takes a Hidden state and a write-on in Play, and edits with the pen (double-click, drag points, pull one forward in Z) like a drawn one
- [ ] Text converted to outlines imports as outlines, with an alert saying so; live `<text>` only gives "No paths found"
- [ ] With several paths selected, the Path panel's Radius, Caps and Trim change all of them in one Ctrl+Z, and read "Mixed" when they differ
- [ ] Dropping an `.svg` in a view-only tab or in Play does nothing

**Time**: 10-15 minutes (comprehensive)

---

## Debugging: What to Check

### "Nothing appears on screen"

Check in order:
1. DevTools console for errors
2. Is the scene empty? (Add a cube with "Add Shape")
3. Is the camera looking at the scene? (Press F to focus)
4. Is the renderer working? (FPS Panel, in Viewport Settings, shows a frame rate?)
5. Is WebGL supported? (Chrome → Settings → Privacy → Site Settings → JavaScript)

### "Undo/redo don't work"

1. Did you use a store action? (All mutations must go through store actions)
2. Did you call `set()` from store? (Direct mutations won't checkpoint)
3. Check DevTools console for errors
4. Reload page → test undo again

### "Changes don't persist"

1. Scene content: does the save status under the scene name say Saved? If not, it says why (offline, conflict, signed out). A new top-level scene field must be in `SceneContent`, `selectSceneContent`, and `loadScene` (see architecture.md §5).
2. Editor preferences: is the field in the store's `partialize`? Check `JSON.parse(localStorage.getItem("libre3d-scene-state"))`
3. Is there a migration error? (Check console on load)

### "Transforms jump/scale weirdly"

1. Are vectors being cloned? (Check updateEntityTransform calls)
2. Is world-space transformation correct? (Check CameraManager & ObjectManager)
3. Are matrices being calculated? (Parent transforms affect children)

### "Materials look wrong"

1. Check material layers in inspector (color, lighting, image layers)
2. Is lighting enabled? (Check ScenePanel lights.intensity > 0)
3. Are textures loading? (DevTools → Network, check for 404s)
4. Check Three.js console output (WebGL errors)

---

## Performance Profiling

### Check Frame Rate

1. Open app
2. DevTools → Performance tab
3. Click record
4. Pan/rotate camera for 10 seconds
5. Stop recording
6. Look for frame rate dips below 60 FPS

**Expected**: Consistent 60 FPS, no stutters

### Check Memory Usage

1. DevTools → Memory tab
2. Take a heap snapshot
3. Interact with app for 1 minute
4. Take another snapshot
5. Compare — memory should be stable (not growing)

### Profile Renders

1. DevTools → React DevTools (extension required)
2. "Highlight updates when components render"
3. Interact with app
4. Watch which components re-render
5. Look for unnecessary re-renders (same component multiple times per action)

---

## Checklist Templates by Change Type

### Bug Fix

- [ ] Smoke test passes
- [ ] Bug no longer reproduces
- [ ] Related features still work
- [ ] No new console errors
- [ ] Regression tests pass (10 minutes)

**Confidence**: High ✅

---

### New Feature

- [ ] Smoke test passes
- [ ] Feature works end-to-end
- [ ] Can undo/redo feature
- [ ] Feature persists after reload
- [ ] Feature exports correctly
- [ ] No console errors
- [ ] Regression tests pass (10 minutes)
- [ ] Performance acceptable (FPS stable)

**Confidence**: High ✅

---

### Refactoring

- [ ] Smoke test passes
- [ ] Behavior unchanged (from user perspective)
- [ ] Performance same or better
- [ ] Regression tests pass (full 15 minutes)
- [ ] Code is clearer (from reviewer perspective)

**Confidence**: High ✅

---

### Documentation

- [ ] Links are valid
- [ ] Code examples run/compile
- [ ] Screenshots are current
- [ ] No typos

**Confidence**: N/A (not code)

---

## Tips for Efficient Testing

1. **Keep dev tools open** — catch console errors immediately
2. **Test on fresh load** — sometimes issues only appear on first load
3. **Test undo/redo often** — this catches state mutation bugs
4. **Test persistence** — close tab completely, not just refresh
5. **Test large scenes** — 50+ entities reveal performance issues
6. **Test all transform modes** — translate, rotate, scale each matter
7. **Check both projection modes** — perspective and orthographic
8. **Use the FPS Panel** (Viewport Settings) — quick FPS check

---

## Test Report Template

When you're done testing, create a brief report:

```
Feature: [Name of feature/fix]
Tester: [Your name]
Date: [Date]
Dev Server: Started at [version from package.json]

Smoke Test: ✅ Pass
[List results]

Feature Tests: ✅ Pass
[List results]

Regressions: ✅ No new issues
[List what you tested]

Console Errors: ✅ None
[Note any warnings]

Performance: ✅ Stable (60 FPS)
[FPS range]

Ready for PR: ✅ Yes
[Any caveats?]
```

---

## When to Ask for Help

If you get stuck:
1. Check [troubleshooting.md](troubleshooting.md)
2. Look at [architecture.md](architecture.md) for data flow
3. Re-read [architecture.md](architecture.md) for the layer your change touches
4. Search existing PRs/issues for similar problems
5. Comment on an issue if you're still stuck

---

## Summary

**Good testing = Confident PRs**

The more thorough you are, the faster code review goes and the more likely your PR is approved on the first pass. You're not trying to find every possible edge case — just ensuring:
1. Your change works
2. You didn't break existing features
3. The code is clean

That's it. You've got this! 🚀
