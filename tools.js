// Tool schemas for the diary assistant (mirrors the Android app's DiaryTools).
// Tools are executed in the browser (the diary lives in IndexedDB); the server only forwards schemas to Groq.
const DATE_DESC =
  "Diary date as ISO yyyy-MM-dd. Resolve words like today/yesterday/last Friday/இன்று/நேற்று/நாளை yourself using the current date given in the system prompt.";

const fn = (name, description, properties, required = []) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});
const str = (description) => ({ type: "string", description });
const int = (description) => ({ type: "integer", description });

export const TOOLS = [
  fn("add_note", "Write a note on a diary date page. Use for anything the user wants remembered/saved/written.",
    { date: str(DATE_DESC), text: str("Note text, in the user's language (keep Tamil in Tamil script).") }, ["date", "text"]),
  fn("get_notes", "Read all entries (notes, photos, locations) on a diary date.", { date: str(DATE_DESC) }, ["date"]),
  fn("search_notes", "Full-text search across the whole diary. Returns matching entries with dates.",
    { query: str("Word or phrase to search for") }, ["query"]),
  fn("save_location", "Save the user's current GPS location (with street address and map link) into the diary.",
    { date: str(DATE_DESC + " Usually today."), label: str("Optional short name for the place, e.g. 'client office', 'hotel'"),
      note: str("Optional extra note to store with the location") }),
  fn("edit_note", "Replace the text of an existing entry. Get the id from get_notes or search_notes first.",
    { id: int("Entry id"), text: str("New full text") }, ["id", "text"]),
  fn("delete_note", "Delete an entry by id. Only when the user clearly asks to delete/remove.", { id: int("Entry id") }, ["id"]),
  fn("navigate_to_date", "Open the diary page for a date on screen.", { date: str(DATE_DESC) }, ["date"]),
  fn("open_camera", "Open the camera to take a photo that will be saved on a diary date.",
    { date: str(DATE_DESC), caption: str("Optional caption for the photo") }),
  fn("start_voice_recording", "Open the date page and start recording an audio voice message (real audio, saved with a transcript).",
    { date: str(DATE_DESC) }),
  fn("record_video", "Open the date page and start recording a video with the camera.", { date: str(DATE_DESC) }),
  fn("attach_document", "Open the date page and let the user pick a file/document (PDF, Word, Excel, PPT, zip…) to attach.",
    { date: str(DATE_DESC) }),
  fn("attach_location", "Same as save_location: attach the current GPS location to a date page.",
    { date: str(DATE_DESC), label: str("Optional place name") }),
  fn("list_recent", "List the most recent diary entries across all dates.", { limit: int("How many, default 10") }),
];
export const TOOL_NAMES = new Set(TOOLS.map((t) => t.function.name));
