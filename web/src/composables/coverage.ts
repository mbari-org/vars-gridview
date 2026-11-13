// Signing off the frame on the stage, as a step in walking a set of frames.

import { useCuration } from "@/stores/curation";
import { useSelection } from "@/stores/selection";
import { useView } from "@/stores/view";

/**
 * Sign off the stage's frame (every object on it is boxed), then go to the
 * next frame when *advance*. A frame already signed off is just passed.
 */
export async function signOffStage(advance = true) {
  const selection = useSelection();
  const view = useView();
  const curation = useCuration();
  const id = selection.focused?.source_id;
  if (!id) return;
  const index = view.frames.findIndex((f) => f.sourceId === id);
  if (curation.status(id).state !== "done" && !(await curation.signOff(id))) return;
  if (!advance) return;
  // A "To do" view drops the frame just signed off; the next one takes its place.
  const frames = view.frames;
  const stayed = frames.some((f) => f.sourceId === id);
  const target = frames[stayed ? index + 1 : index];
  if (!target) return;
  if (view.groupBy === "frame") selection.clickFrame(target.sourceId);
  else selection.click(target.boxes[0].uuid);
}

export async function reopenStage() {
  const id = useSelection().focused?.source_id;
  if (id && useCuration().status(id).state !== "open") await useCuration().reopen(id);
}
