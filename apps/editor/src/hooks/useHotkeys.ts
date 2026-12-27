import { useEffect } from "react";
import { useEditorStore } from "../store/useEditorStore";
import { isEffectivelyLocked } from "../scene/entityIndex";
import { editPath } from "../viewport/hooks/useViewportPenTool";

interface UseHotkeysProps {
  onDuplicate?: () => void;
  onNewFile?: () => void;
  /** Ctrl/Cmd+S: the editor saves by itself, so this only says so. */
  onSave?: () => void;
}

export function useHotkeys({ onDuplicate, onNewFile, onSave }: UseHotkeysProps = {}) {
  const setEditorState = useEditorStore((state) => state.setEditorState);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Ctrl/Cmd+S is taken from the browser (it would open "Save page as…") everywhere, including
      // in Play and in text fields, which the checks below skip.
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        onSave?.();
        return;
      }

      // An open dialog has the keyboard: Delete must not remove the selected object behind it.
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;

      // Don't trigger hotkeys if user is typing in an input field. Undo is the exception from a
      // slider, which keeps focus after a drag, and from a toggle reached with Tab: neither holds
      // text to undo, so it steps history like everywhere else.
      const activeEl = document.activeElement;
      const holdsNoText = activeEl?.tagName === "INPUT" && ["range", "checkbox"].includes((activeEl as HTMLInputElement).type);
      const isUndo = (event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase());
      if (
        activeEl &&
        !(holdsNoText && isUndo) &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.getAttribute("contenteditable") === "true")
      ) {
        return;
      }

      const cmdOrCtrl = event.ctrlKey || event.metaKey;

      // A dropdown keeps focus after a pick, and letters pick from it: plain keys are its own.
      if (activeEl?.tagName === "SELECT" && !cmdOrCtrl) return;

      // Play is for looking: Stop must find the scene and selection as they were, so only the
      // camera zoom shortcuts work while it runs.
      const isZoomShortcut = cmdOrCtrl && ["=", "+", "-"].includes(event.key);
      if (useEditorStore.getState().isPreviewMode && !isZoomShortcut) {
        return;
      }

      // Ctrl/Cmd shortcuts
      if (cmdOrCtrl) {
        const key = event.key.toLowerCase();

        if (key === "d") {
          event.preventDefault();
          onDuplicate?.();
          return;
        }

        if (key === "n") {
          event.preventDefault();
          onNewFile?.();
          return;
        }

        // Group the selection into a new group node. Two or more entities only —
        // the store action itself still rejects illegal groupings (cycles, the
        // imported-model boundary). Shift is left free for a future Ungroup.
        if (key === "g" && !event.shiftKey) {
          event.preventDefault();
          const selectedIds = useEditorStore.getState().selectedEntityIds;
          if (selectedIds.length > 1) {
            useEditorStore.getState().groupEntities(selectedIds);
          }
          return;
        }

        if (key === "z") {
          event.preventDefault();
          // View only: there's no history to step through (the store drops other edits itself).
          if (useEditorStore.getState().readOnlyReason) {
            return;
          }
          if (event.shiftKey) {
            useEditorStore.temporal.getState().redo();
          } else {
            useEditorStore.temporal.getState().undo();
          }
          return;
        }

        // Windows' other redo (Cmd+Y is a Mac browser's history).
        if (key === "y" && event.ctrlKey) {
          event.preventDefault();
          if (!useEditorStore.getState().readOnlyReason) useEditorStore.temporal.getState().redo();
          return;
        }

        // Viewport Zooming
        if (key === "=" || key === "+" || event.key === "=" || event.key === "+") {
          event.preventDefault();
          const currentZoom = useEditorStore.getState().viewportZoom;
          const nextZoom = Math.max(10, Math.min(500, currentZoom + 10));
          setEditorState({ viewportZoom: nextZoom });
          return;
        }

        if (key === "-" || event.key === "-") {
          event.preventDefault();
          const currentZoom = useEditorStore.getState().viewportZoom;
          const nextZoom = Math.max(10, Math.min(500, currentZoom - 10));
          setEditorState({ viewportZoom: nextZoom });
          return;
        }
      }

      // Single key shortcuts (no modifiers)
      if (!cmdOrCtrl && !event.altKey && !event.shiftKey) {
        switch (event.key.toLowerCase()) {
          // A transform tool puts the pen down.
          case "w":
            setEditorState({ activeTransformTool: "translate", penTool: null });
            break;
          case "e":
            setEditorState({ activeTransformTool: "rotate", penTool: null });
            break;
          case "r":
            setEditorState({ activeTransformTool: "scale", penTool: null });
            break;
          case "p": {
            const { penTool, setPenTool } = useEditorStore.getState();
            setPenTool(penTool?.mode === "draw" ? null : { mode: "draw", pathId: null, selectedPoints: [] });
            break;
          }
          // Edits the selected path's points (the pen takes Enter itself while it's on).
          case "enter": {
            const selectedIds = useEditorStore.getState().selectedEntityIds;
            if (selectedIds.length === 1) editPath(selectedIds[0]);
            break;
          }
          case "delete":
          case "backspace": {
            const { entities, selectedEntityIds } = useEditorStore.getState();
            const deletableIds = selectedEntityIds.filter((id) => !isEffectivelyLocked(entities, id));
            if (deletableIds.length > 0) {
              useEditorStore.getState().removeEntity(deletableIds);
            }
            break;
          }
          case "f": {
            const selectedIds = useEditorStore.getState().selectedEntityIds;
            if (selectedIds.length > 0) {
              window.dispatchEvent(new CustomEvent("libre3d-center-on-selected"));
              window.dispatchEvent(new CustomEvent("libre3d-orientate-to-selected"));
            }
            break;
          }
          default:
            break;
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onDuplicate, onNewFile, onSave, setEditorState]);
}
