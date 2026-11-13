// Signing off the frame on the stage, as a step in walking a set of frames.

import { useCuration } from "@/stores/curation";
import { useSelection } from "@/stores/selection";
import { useToasts } from "@/stores/toasts";
import { useView } from "@/stores/view";

function needClasses(): boolean {
  if (useCuration().classes.length) return false;
  useToasts().push("info", "Choose the classes you are checking", "Add them on the stage, above the frame.");
  return true;
}

/**
 * Sign off the stage's frame for the classes being checked (every object of
 * each is boxed, or none is there), then go to the next frame when
 * *advance*. Classes already signed off are left as they are.
 */
export async function signOffStage(advance = true) {
  const selection = useSelection();
  const view = useView();
  const curation = useCuration();
  const id = selection.focused?.source_id;
  if (!id || needClasses()) return;
  const index = view.frames.findIndex((f) => f.sourceId === id);
  const todo = curation.status(id).classes.filter((c) => c.state !== "done").map((c) => c.concept);
  if (todo.length && !(await curation.signOff(id, todo))) return;
  if (!advance) return;
  // A "To do" view drops the frame just signed off; the next one takes its place.
  const frames = view.frames;
  const stayed = frames.some((f) => f.sourceId === id);
  const target = frames[stayed ? index + 1 : index];
  if (!target) return;
  if (view.groupBy === "frame") selection.clickFrame(target.sourceId);
  else selection.click(target.boxes[0].uuid);
}

/** Reopen the classes being checked on the stage's frame. */
export async function reopenStage() {
  const curation = useCuration();
  const id = useSelection().focused?.source_id;
  if (!id) return;
  const signed = curation.status(id).classes.filter((c) => c.signoff).map((c) => c.concept);
  if (signed.length) await curation.reopen(id, signed);
}
