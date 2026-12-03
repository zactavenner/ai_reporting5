const TRANSCRIPTION_URL = "https://ai.gateway.lovable.dev/v1/audio/transcriptions";
const TRANSCRIPTION_MODEL = "openai/gpt-4o-mini-transcribe";
// Primary meeting transcriber (huddles + weekly calls). Falls back to the gateway model.
const OPENROUTER_TRANSCRIPTION_URL = "https://openrouter.ai/api/v1/audio/transcriptions";
export const PRIMARY_TRANSCRIPTION_MODEL = "fish-audio/transcribe-2-pro:free";

function openRouterKey() {
  return (Deno.env.get("OPENROUTER_API_KEY") || "").trim().replace(/^['"]+|['"]+$/g, "").replace(/\s+/g, "");
}

async function postTranscription(url: string, key: string, model: string, audio: Blob, fileName: string, prompt?: string) {
  const form = new FormData();
  form.append("model", model);
  form.append("file", audio, fileName);
  if (prompt) form.append("prompt", prompt);
  const response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form });
  if (!response.ok) {
    throw new Error(`Transcription (${model}) failed ${response.status}: ${(await response.text().catch(() => "")).slice(0, 300)}`);
  }
  const data = await response.json();
  return String(data?.text || "").trim();
}

export async function transcribeRecording(
  audio: Blob,
  opts: { prompt?: string; fileName?: string } = {},
): Promise<string> {
  if (!audio || audio.size < 1024) return "";

  const contentType = audio.type || "audio/webm";
  const ext = contentType.includes("wav")
    ? "wav"
    : contentType.includes("mpeg") || contentType.includes("mp3")
      ? "mp3"
      : contentType.includes("mp4")
        ? "mp4"
        : "webm";

  const fileName = opts.fileName || `recording.${ext}`;

  const orKey = openRouterKey();
  const MULTIPART_LIMIT = 24 * 1024 * 1024;
  if (audio.size > MULTIPART_LIMIT) {
    // Fish Audio accepts neither links nor large inline audio; 25 MB is a hard provider cap.
    throw new Error(`Recording is ${(audio.size / 1048576).toFixed(1)} MB; transcription limit is 25 MB`);
  }
  if (orKey) {
    try {
      const text = await postTranscription(OPENROUTER_TRANSCRIPTION_URL, orKey, PRIMARY_TRANSCRIPTION_MODEL, audio, fileName, opts.prompt);
      if (text) return text;
      console.warn("primary transcription returned empty text; falling back");
    } catch (e) {
      console.warn("primary transcription failed; falling back:", e instanceof Error ? e.message : e);
    }
  }

  const apiKey = Deno.env.get("LOVABLE_API_KEY");
  if (!apiKey) throw new Error("No transcription provider configured");
  return await postTranscription(TRANSCRIPTION_URL, apiKey, TRANSCRIPTION_MODEL, audio, fileName, opts.prompt);
}
