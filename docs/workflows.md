# GridView workflows

How people use GridView, what gets in their way, and what was done about it.
The stories are written from three seats: the **annotator** (a taxonomic
expert labeling and checking boxes), the **curator** (assembling training
data for detectors and classifiers), and the **reviewer** (checking someone
else's work). Most of us sit in all three.

## What good training data needs

These are the practices the workflows below serve. They come from how
detectors and classifiers fail when the data is wrong, not from taste.

1. **Complete coverage, per class.** A detector learns that anything
   unboxed on a training frame is background. One missed animal on a frame
   teaches the model to miss it. "Every object is boxed" only means
   something for a list of classes, and that list changes, so coverage is
   recorded per frame and per class, as LVIS does: *exhaustive* (every
   object of the class is boxed), *negative* (checked, none there), or
   *unknown* (not checked; training should not treat the frame as
   background for that class). Classes are exact concepts: the taxonomy
   changes, so a sign-off for a genus says nothing about its species.
2. **Whole frames, not single boxes.** Training on some boxes of a frame and
   not others is the same mistake as a missing box. Training flags should
   agree across a frame.
3. **One box per object.** A box drawn twice (two detector passes, or a
   person redrawing what a model had) counts the object twice and, when the
   copies disagree on the label, teaches both labels.
4. **No near-duplicates across the archive.** The same animal on consecutive
   frames, or the same still uploaded twice, inflates counts and leaks
   between training and validation splits, so scores look better than the
   model is.
5. **Consistent labels.** The same thing gets the same name at the same rank.
   Neighbor voting, outliers within a label and clusters find the
   inconsistencies; people fix them.
6. **Verified before trained.** Machine boxes go to training only after a
   person has looked. Verification and the training flag are separate
   facts, both kept in VARS.
7. **Traceable.** Who changed what, and when, so a reviewer can check work and
   a curator can say what went into a model.

## User stories

### Triage machine detections (annotator)

- *As an annotator, I query a detector's boxes for a concept, unverified,
  and work through them fastest-to-decide first.* Filters (generator,
  concept, Not verified), sort by confidence, the confidence range, and
  keyboard actions (V, A, L, 1-9, Del) cover it. **Rough edge:** acting on one
  box left focus where it was; going box by box meant a click or arrow
  between every decision. **Done:** *Going box by box* (Settings, Editing)
  moves to the next box after V, T, A or 1-9 on a single box.
- *I want to see the whole frame while deciding.* The stage shows it, with
  every box VARS has on it.
- *I relabel a cluster of look-alikes in one go.* Visual clusters, Map, drag
  select, L.

### Get every object on a training frame boxed (annotator, curator)

- *As a curator, I pull the frames whose boxes are marked for training and
  walk them one at a time, drawing whatever is missing.* Frame view (G), J/K,
  B to draw. **Missing:** nothing recorded that a frame had been checked, so
  work could not be split, resumed or trusted. **Done:** *Class sign-off*
  (E). The stage lists the classes being checked (a query's concept filter
  fills them in; add or remove others there). E records, for each class,
  that every object of it on the frame is boxed, or that none is there,
  kept by GridView for everyone with who and when and the class's boxes at
  the time. A class whose boxes change afterward (a box added, deleted or
  relabeled into or out of it) shows as changed, not complete; boxes of
  other classes don't matter to it. E signs off and moves to the next
  frame; Shift+E reopens. Classes signed off on the frame but not being
  checked are listed as *also checked*.
- *Checking for a class can mean finding none.* **Done:** a sign-off with
  no boxes of the class is a negative: the class was looked for and is
  absent. Negatives matter as much as boxes for a detector.
- *A campaign has to find the frames where a class was missed.* A query for
  a class's boxes only returns frames that already have one, so it can
  never show a frame where every one was missed. **Done:** campaigns start
  from frames instead: query a dive, a time range, or the boxes *Marked for
  training*, and add *Not signed off for* with the classes being checked.
  That filter leaves out frames already signed off for all of them (unless
  a box of one appeared since), so paging walks only unfinished frames;
  the page says how many boxes it left out. *Signed off for* opens the
  finished ones. The classes being checked follow the filter, and are
  remembered across reloads.
- *Some animals come in swarms too thick to box one by one.* VARS records a
  box around a group with `population-quantity` on the observation (999
  for "a bunch"). For training that is a crowd region (COCO's `iscrowd`):
  neither one instance nor background. **Done:** tiles show *many* or the
  count, the observation panel sets a count, a bunch, or one animal, and
  the context menu toggles it, all undoable. A class sign-off counts such
  boxes as boxed; the stage says how many there are.
- *I want to know how far along a set is.* **Done:** the Coverage filter
  counts the page's frames still to do and done for the classes being
  checked, and shows only one or the other. Frame tiles carry a shield:
  green when signed off for them all, amber when some changed since.
- *ML pipelines need the coverage.* **Done:** `GET /api/coverage/export`
  returns every sign-off as TSV: imaged moment, concept, `exhaustive` or
  `negative`, who, when, box UUIDs. A frame and concept not listed is
  unknown. Pipelines map concepts to their own classes; GridView doesn't
  resolve the taxonomy for them.
- *A frame should be all in training or not at all.* **Missing:** nothing
  showed a frame with some boxes marked for training and others not.
  **Done:** frames like that are flagged on the stage and in frame tiles,
  the *Partly in training* filter finds them, and *Mark all* (one frame) or
  *Mark them for training* (every frame shown) fixes them.

### Remove duplicates (curator)

- *Same object, boxed twice on one frame.* The *Drawn twice* filter found
  these, but only among the boxes the query returned: a person's "Nanomia"
  box over a detector's "Physonectae" box was invisible to a Nanomia query.
  **Done:** *Drawn twice* now loads every box on the page's frames from
  VARS (a few requests in all), so duplicates are found against everything
  on the frame. Copies that disagree on the label are marked as label conflicts,
  since deleting one of those is a decision about the name, not a cleanup.
- *Same animal or image, different frames, anywhere in VARS.* **Missing.**
  **Done:** *Find copies* looks up each shown box's nearest
  neighbors in the vector database and groups boxes whose crops are nearly
  identical (similarity above a threshold in Settings), loading copies from
  outside the page. Groups sit together in the grid, numbered, best
  copy first and marked *keep* (verified, then a person's, then most
  confident); *Select the extra copies* then Delete removes the rest, with
  undo. Groups that disagree on the label are left out of the selection:
  deleting one of those picks a name. The 95% default is a starting point
  that needs checking against real DINOv3 vectors (Settings, Analysis).

### Keep labels consistent (annotator, reviewer)

- Check labels (C), label doubt filter and sort, outliers in label, visual
  clusters and the Map cover this already.
- *I want to fix every box of an individual at once.* Identity linking (N)
  and "select every sighting" cover it.

### Review someone's work (reviewer)

- *Show me what changed today, or what a person verified.* Undo history
  is per session and gone on sign-out. **Done:** an activity log kept by
  the server for everyone: every change that changed something (label,
  verify, training, accept, move, draw, delete, individual, group, undo,
  redo, sign-off, reopen), with who, when and the boxes. The Activity
  dialog (top bar) filters by person, kind and period, and opens one
  entry's boxes or all of them as a list noted with what was done.
  `GET /api/activity` serves the same.

### Know what the training set holds (curator)

- *Which classes are over- and under-represented?* Page counts only cover
  the page. **Done:** the Training set dialog (top bar) counts training
  boxes per concept across all of VARS, or within the query's filters,
  with how many are verified and how many frames are signed off for each
  (boxed, or checked and absent). Concepts far below the median are marked
  rare; each opens its training boxes.

### Share and repeat work (everyone)

- Saved queries, links, files and drag and drop cover it; see the README.

## Not done yet

1. **Twin imaged moments.** A frame's boxes are found through the imaged
   moments the query returned. Two imaged moments a few milliseconds apart
   on the same video (two annotators, or a detector and a person, each
   creating their own) are one frame to a person but two frames to
   GridView, so a sign-off or a duplicate check sees half the boxes.
   Finding them needs a time-window query per frame; merging them needs
   moving observations between moments in VARS. On hold.
2. **Background frames.** Negatives cover frames that have some box on
   them. Frames with nothing on them at all have no box for a query to
   find; signing those off needs frames to come from somewhere other than a
   box query (a video and time, or an image reference).
3. **Finding misses.** Before signing off a class on a frame, show regions
   that look like the class but have no box (vector search over unboxed
   crops, or a detector's proposals). Depends on how well unboxed crops
   embed.
