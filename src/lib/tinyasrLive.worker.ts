/* tinyasr WebAssembly worker. Public engine/model downloads only; no audio upload. */
const scope = self as any;
let engine: any = null;
let models = 0;
let session = 0;
const memory = () => new Uint8Array(engine.memory.buffer);
const text = (pointer: number) => {
  if (!pointer) return '';
  const bytes = memory();
  let end = pointer;
  while (bytes[end]) end++;
  return new TextDecoder().decode(bytes.slice(pointer, end));
};
const put = (bytes: Uint8Array) => {
  const pointer = engine.tinyasr_alloc(bytes.length);
  memory().set(bytes, pointer);
  return [pointer, bytes.length] as const;
};
const free = ([pointer, length]: readonly [number, number]) => engine.tinyasr_dealloc(pointer, length);
const cstring = (value: string) => put(new TextEncoder().encode(value + '\0'));

async function fetchBytes(url: string) {
  const response = await fetch(url, { cache: 'force-cache' });
  if (!response.ok) throw new Error(`Speech file download failed (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}
async function unpack(bytes: Uint8Array) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open the speech model');
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function events(pointer: number) {
  const value = text(pointer);
  return value ? JSON.parse(value) : [];
}
function withSamples(samples: Float32Array, run: (pointer: number) => number) {
  const pointer = engine.tinyasr_alloc(samples.length * 4);
  new Float32Array(engine.memory.buffer, pointer, samples.length).set(samples);
  try { return events(run(pointer)); }
  finally { engine.tinyasr_dealloc(pointer, samples.length * 4); }
}
function createSession(lang: string) {
  const code = cstring(lang);
  const error = engine.tinyasr_alloc(512);
  memory()[error] = 0;
  const clock = typeof engine.tinyasr_clock === 'function' ? engine.tinyasr_clock() : 0;
  const created = engine.tinyasr_session_new(models, code[0], clock, 1, 0, error, 512);
  const reason = text(error);
  free(code);
  engine.tinyasr_dealloc(error, 512);
  if (!created) throw new Error(reason || 'Could not start on-device captions');
  return created;
}

scope.onmessage = async (event: MessageEvent) => {
  const message = event.data;
  try {
    if (message.type === 'init') {
      scope.postMessage({ type: 'status', text: 'Downloading on-device speech model…' });
      const [wasm, packedVad, packedModel] = await Promise.all([
        fetchBytes(message.engineUrl), fetchBytes(message.vadUrl), fetchBytes(message.modelUrl),
      ]);
      scope.postMessage({ type: 'status', text: 'Loading on-device captions…' });
      const [vad, model] = await Promise.all([unpack(packedVad), unpack(packedModel)]);
      engine = (await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } })).instance.exports;
      const a = put(model), v = put(vad), error = engine.tinyasr_alloc(512);
      memory()[error] = 0;
      models = engine.tinyasr_load(a[0], a[1], v[0], v[1], error, 512);
      const reason = text(error);
      free(a); free(v); engine.tinyasr_dealloc(error, 512);
      if (!models) throw new Error(reason || 'Could not load the speech model');
      session = createSession(message.lang || 'en');
      scope.postMessage({ type: 'ready' });
    } else if (message.type === 'audio' && session) {
      const next = withSamples(message.x, pointer => engine.tinyasr_session_push(session, pointer, message.x.length));
      if (next.length) scope.postMessage({ type: 'events', events: next });
    } else if (message.type === 'stop' && session) {
      const final = events(engine.tinyasr_session_finish(session));
      engine.tinyasr_session_free(session);
      session = 0;
      if (final.length) scope.postMessage({ type: 'events', events: final });
    }
  } catch (error) {
    scope.postMessage({ type: 'error', text: error instanceof Error ? error.message : 'On-device captions failed' });
  }
};
