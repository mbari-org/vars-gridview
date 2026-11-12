// Opening queries from outside the app: files (picked or dropped), text
// dragged from another window, and shared links. Box lists (CSV/TSV) open
// as lists; query documents open in the builder or go to the library.

import { ref } from "vue";
import { parseBoxList } from "@/lib/boxlist";
import { copyText, downloadText } from "@/lib/browser";
import { plural } from "@/lib/labels";
import {
  bundle,
  decodeLink,
  encodeLink,
  fileName,
  MAX_LINK,
  parseDocs,
  toDoc,
  type NamedBody,
  type QueryBody,
} from "@/lib/querydoc";
import { useLibrary } from "@/stores/library";
import { useQuery } from "@/stores/query";
import { useToasts } from "@/stores/toasts";

/** The MIME type a dragged query carries inside the app. */
export const QUERY_MIME = "application/x-gridview-query";
/** A query is being dragged out of the library (not into the app). */
export const draggingOut = ref(false);
/** And the saved query's id, so dropping it in the builder links back. */
export const QUERY_ID_MIME = "application/x-gridview-query-id";

const isJson = (f: File) => /\.json$/i.test(f.name) || f.type === "application/json";
const baseName = (name: string) => name.replace(/(\.gridview)?\.json$/i, "").replace(/\.[^.]+$/, "");

/**
 * Open one query in the builder, offering to keep it; several go straight
 * to the library.
 */
export async function openQueries(items: NamedBody[], source: string) {
  const toasts = useToasts();
  const library = useLibrary();
  if (items.length === 1) {
    const [item] = items;
    await useQuery().restore(item.body);
    toasts.push("info", `Opened "${item.name}"`, `From ${source}. Run it, or keep it in your saved queries.`, {
      label: "Save",
      run: async () => {
        const saved = await library.saveQuery(item);
        if (saved) useQuery().origin = saved.id;
      },
    });
  } else {
    await library.importQueries(items);
  }
}

/** Open dropped or picked files. */
export async function openFiles(files: File[]) {
  const toasts = useToasts();
  const docs: NamedBody[] = [];
  for (const file of files) {
    const text = await file.text();
    if (isJson(file)) {
      try {
        docs.push(...parseDocs(text, baseName(file.name)));
      } catch (error) {
        toasts.push("error", `Could not open ${file.name}`, (error as Error).message);
      }
      continue;
    }
    const list = parseBoxList(text, file.name);
    if (!list.boxes.length) {
      toasts.push("error", `No box UUIDs in ${file.name}`, "Expected an association_uuid (or uuid) column, or a .json query.");
      continue;
    }
    if (list.rejected) toasts.push("info", `${plural(list.rejected, "line")} in ${file.name} named no box`);
    await useQuery().openList(list);
  }
  if (docs.length) await openQueries(docs, files.length === 1 ? files[0].name : plural(files.length, "file"));
}

/** Open whatever was dropped: a dragged query, files, or JSON text. */
export async function openDrop(data: DataTransfer) {
  const savedId = data.getData(QUERY_ID_MIME);
  const saved = useLibrary().saved.find((q) => q.id === savedId);
  if (saved) {
    await useQuery().restore(saved.body, saved.id);
    return;
  }
  const dragged = data.getData(QUERY_MIME);
  if (dragged) {
    await openQueries(parseDocs(dragged), "your library");
    return;
  }
  if (data.files.length) {
    await openFiles([...data.files]);
    return;
  }
  const text = data.getData("text/plain").trim();
  if (!text) return;
  try {
    await openQueries(parseDocs(text, "Dropped query"), "dropped text");
  } catch {
    useToasts().push("error", "That isn't a query", "Drop a .json query, a CSV of boxes, or a saved query.");
  }
}

/** Put a query on a drag: as JSON text, and as a file where Chrome allows. */
export function dragQuery(event: DragEvent, item: NamedBody & { id?: string }) {
  const data = event.dataTransfer;
  if (!data) return;
  if (item.id) data.setData(QUERY_ID_MIME, item.id);
  draggingOut.value = true;
  const json = JSON.stringify(toDoc(item.name, item.description, item.body), null, 2);
  data.effectAllowed = "copyMove";
  data.setData(QUERY_MIME, json);
  data.setData("text/plain", json);
  data.setData("DownloadURL", `application/json:${fileName(item.name)}:data:application/json;charset=utf-8,${encodeURIComponent(json)}`);
}

export function exportQuery(item: NamedBody) {
  downloadText(fileName(item.name), JSON.stringify(toDoc(item.name, item.description, item.body), null, 2));
}

export function exportAll(items: NamedBody[]) {
  const day = new Date().toISOString().slice(0, 10);
  downloadText(`gridview-queries-${day}.json`, JSON.stringify(bundle(items), null, 2));
}

export function linkTo(body: QueryBody): string | null {
  const code = encodeLink(body);
  if (code.length > MAX_LINK) return null;
  return `${location.origin}${location.pathname}#q=${code}`;
}

async function copy(text: string, what: string) {
  try {
    await copyText(text);
    useToasts().push("info", `Copied ${what}`);
  } catch {
    useToasts().push("error", "Could not copy to the clipboard");
  }
}

export async function copyLink(body: QueryBody) {
  const link = linkTo(body);
  if (!link) {
    useToasts().push("error", "Too long for a link", "Export it as a file instead.");
    return;
  }
  await copy(link, "a link to this query");
}

export function copyJson(item: NamedBody) {
  return copy(JSON.stringify(toDoc(item.name, item.description, item.body), null, 2), "the query as JSON");
}

/** Open a query shared as a link (#q=...), then tidy the address bar. */
export async function openLinkedQuery() {
  const match = /^#q=([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!match) return;
  history.replaceState(null, "", location.pathname + location.search);
  try {
    const body = decodeLink(match[1]);
    await useQuery().restore(body);
    useToasts().push("info", "Opened a shared query", undefined, { label: "Run", run: () => useQuery().run() });
  } catch (error) {
    useToasts().push("error", "Could not open the shared link", (error as Error).message);
  }
}
