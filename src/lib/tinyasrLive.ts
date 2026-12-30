import engineAsset from '@/assets/tinyasr/tinyasr.wasm.asset.json';
import vadAsset from '@/assets/tinyasr/silero_vad.onnx.gz.asset.json';
import modelAsset from '@/assets/tinyasr/en-ru-uk.tzf.gz.asset.json';

export type TinyasrWord = { text: string; start?: number; end?: number; join?: boolean };
export type TinyasrEvent =
  | { type: 'commit'; words: TinyasrWord[] }
  | { type: 'replace'; words: TinyasrWord[] }
  | { type: 'partial'; open: TinyasrWord[]; tail: TinyasrWord[] }
  | { type: 'eou'; at: number; p: number };

export function joinTinyasrWords(words: TinyasrWord[]) {
  let out = '';
  for (const word of words || []) {
    const text = String(word?.text ?? '');
    if (!text) continue;
    if (out && !word?.join && !text.startsWith('\n')) out += ' ';
    out += text;
  }
  return out.trim();
}

type Callbacks = {
  onStatus: (text: string) => void;
  onReady: () => void;
  onEvents: (events: TinyasrEvent[]) => void;
  onError: (text: string) => void;
};

// Audio is resampled in an AudioWorklet and recognized in a Web Worker. Only
// the public engine/model files are fetched; meeting audio stays in the tab.
export function startTinyasrLive(stream: MediaStream, callbacks: Callbacks) {
  const worker = new Worker(new URL('./tinyasrLive.worker.ts', import.meta.url), { type: 'module' });
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let node: AudioWorkletNode | null = null;
  let workletUrl: string | null = null;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (node) node.port.onmessage = null;
    try { source?.disconnect(); } catch { /* already disconnected */ }
    try { node?.disconnect(); } catch { /* already disconnected */ }
    void context?.close().catch(() => {});
    worker.terminate();
    if (workletUrl) URL.revokeObjectURL(workletUrl);
  };
  const fail = (text: string) => {
    if (stopped) return;
    callbacks.onError(text);
    stop();
  };

  const openAudio = async () => {
    context = new AudioContext();
    if (context.state === 'suspended') await context.resume();
    const processor = `class TinyasrResampler extends AudioWorkletProcessor{constructor(){super();this.r=sampleRate/16000;this.t=0;this.p=0;this.q=0;this.o=[]}
process(i){const c=i[0][0];if(!c)return true;const r=this.r,n=c.length,x=new Float32Array(n);
for(let j=0;j<n;j++){const a=j>0?c[j-1]:this.p,b=c[j],d=j+1<n?c[j+1]:c[j];x[j]=r>=2?(a+b+d)/3:b}
let t=this.t;while(t<n-1){const k=Math.floor(t),f=t-k,a=k<0?this.q:x[k];this.o.push(a+(x[k+1]-a)*f);t+=r}
this.t=t-n;this.p=c[n-1];this.q=x[n-1];
if(this.o.length>=640){const o=Float32Array.from(this.o);this.o=[];this.port.postMessage(o,[o.buffer])}return true}}
registerProcessor("tinyasr-resampler",TinyasrResampler)`;
    workletUrl = URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }));
    await context.audioWorklet.addModule(workletUrl);
    if (stopped) return;
    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, 'tinyasr-resampler');
    node.port.onmessage = event => {
      if (stopped) return;
      const samples = event.data as Float32Array;
      worker.postMessage({ type: 'audio', x: samples }, [samples.buffer]);
    };
    source.connect(node);
  };

  worker.onmessage = event => {
    if (stopped) return;
    const message = event.data;
    if (message.type === 'status') callbacks.onStatus(message.text);
    else if (message.type === 'events') callbacks.onEvents(message.events);
    else if (message.type === 'error') fail(message.text || 'On-device captions could not start');
    else if (message.type === 'ready') {
      void openAudio().then(() => { if (!stopped) callbacks.onReady(); })
        .catch(() => fail('Live captions could not access the meeting audio'));
    }
  };
  worker.onerror = () => fail('On-device captions could not start');
  worker.postMessage({
    type: 'init',
    engineUrl: engineAsset.url,
    vadUrl: vadAsset.url,
    modelUrl: modelAsset.url,
    lang: 'en',
  });
  return { stop };
}
