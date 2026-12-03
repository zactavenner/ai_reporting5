import { useEffect, useRef, useState } from 'react';

export interface MeetingAudio {
  stream: MediaStream;
  mic: MediaStream;
  participants: MediaStream | null;
}

interface RecognitionResult { isFinal: boolean; 0: { transcript: string } }
interface RecognitionEvent { resultIndex: number; results: ArrayLike<RecognitionResult> }
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: (track?: MediaStreamTrack) => void;
  abort: () => void;
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

// Older implementations silently ignore start(track), which would falsely
// imply that shared participant audio was being transcribed.
export function supportsSpeechAudioTrack(userAgent: string) {
  if (/Android|iPhone|iPad|Mobile/i.test(userAgent)) return false;
  const chromium = userAgent.match(/(?:Chrome|Chromium)\/(\d+)/);
  const firefox = userAgent.match(/Firefox\/(\d+)/);
  return Number(chromium?.[1] || 0) >= 135 || Number(firefox?.[1] || 0) >= 160;
}

export function useMeetingLiveTranscript(audio: MeetingAudio | null, meetingId?: string) {
  const [entries, setEntries] = useState<{ text: string; at: number }[]>([]);
  const startedAt = useRef<number | null>(null);
  const [interim, setInterim] = useState('');
  const [status, setStatus] = useState('Recording inactive');
  const [listening, setListening] = useState(false);
  const [micSpeaking, setMicSpeaking] = useState(false);
  const [participantsSpeaking, setParticipantsSpeaking] = useState(false);
  const [micConnected, setMicConnected] = useState(false);
  const [participantsConnected, setParticipantsConnected] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);
  const session = useRef(0);

  useEffect(() => { setEntries([]); setInterim(''); startedAt.current = null; }, [meetingId]);

  useEffect(() => {
    const micTracks = audio?.mic.getAudioTracks() || [];
    const micEnded = () => setMicConnected(micTracks.some(track => track.readyState === 'live'));
    micEnded();
    micTracks.forEach(track => track.addEventListener('ended', micEnded));
    setParticipantsConnected(!!audio?.participants?.getAudioTracks().some(track => track.readyState === 'live'));
    const tracks = audio?.participants?.getAudioTracks() || [];
    const ended = () => setParticipantsConnected(tracks.some(track => track.readyState === 'live'));
    tracks.forEach(track => track.addEventListener('ended', ended));
    return () => {
      tracks.forEach(track => track.removeEventListener('ended', ended));
      micTracks.forEach(track => track.removeEventListener('ended', micEnded));
    };
  }, [audio]);

  useEffect(() => {
    setMicSpeaking(false); setParticipantsSpeaking(false);
    if (!audio) return;
    let context: AudioContext | undefined;
    let interval: ReturnType<typeof setInterval> | undefined;
    try {
      context = new AudioContext();
      void context.resume().catch(() => {});
      const watch = (stream: MediaStream | null) => {
        if (!stream?.getAudioTracks().some(track => track.readyState === 'live')) return null;
        const analyser = context?.createAnalyser();
        if (!analyser || !context) return null;
        analyser.fftSize = 256;
        context.createMediaStreamSource(stream).connect(analyser);
        return analyser;
      };
      const mic = watch(audio.mic);
      const participants = watch(audio.participants);
      const speaking = (analyser: AnalyserNode | null) => {
        if (!analyser) return false;
        const samples = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(samples);
        return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length) > 0.015;
      };
      interval = setInterval(() => {
        setMicSpeaking(speaking(mic));
        setParticipantsSpeaking(speaking(participants));
      }, 150);
    } catch { /* Captions can still work if level metering is unavailable. */ }
    return () => { clearInterval(interval); void context?.close().catch(() => {}); };
  }, [audio]);

  useEffect(() => {
    const generation = ++session.current;
    setListening(false); setError(false); setInterim('');
    if (!audio) { setStatus('Recording inactive'); return; }
    const Speech = (window as SpeechWindow).SpeechRecognition || (window as SpeechWindow).webkitSpeechRecognition;
    const trackSupported = supportsSpeechAudioTrack(navigator.userAgent);
    const participantsLive = !!audio.participants?.getAudioTracks().some(candidate => candidate.readyState === 'live');
    if (!Speech || (participantsLive && !trackSupported)) {
      setStatus('Live captions unavailable — use desktop Chrome or Edge 135+');
      setError(true);
      return;
    }
    const track = (participantsLive ? audio.stream : audio.mic).getAudioTracks()[0];
    if (!track || track.readyState !== 'live') {
      setStatus('Microphone disconnected'); setError(true); return;
    }
    const recognition = new Speech();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    let disposed = false;
    let fatal = false;
    let restartTimer: ReturnType<typeof setTimeout> | undefined;
    let connectionTimer: ReturnType<typeof setTimeout> | undefined;
    let restarts = 0;
    const current = () => !disposed && session.current === generation;
    const fail = (message: string) => {
      fatal = true;
      clearTimeout(connectionTimer);
      setListening(false); setError(true); setStatus(message);
    };
    const start = () => {
      if (!current() || fatal) return;
      setListening(false); setStatus('Connecting live captions…');
      connectionTimer = setTimeout(() => {
        if (current()) { fail('Live captions did not connect — recording continues'); recognition.abort(); }
      }, 10000);
      try { if (trackSupported) recognition.start(track); else recognition.start(); }
      catch { fail('Live captions could not start'); }
    };
    recognition.onstart = () => {
      if (!current()) return;
      clearTimeout(connectionTimer);
      if (startedAt.current === null) startedAt.current = Date.now();
      setListening(true); setError(false); setStatus('Listening');
    };
    recognition.onresult = event => {
      if (!current()) return;
      restarts = 0;
      const final: string[] = [];
      const pending: string[] = [];
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result[0].transcript.trim();
        if (text) (result.isFinal ? final : pending).push(text);
      }
      if (final.length) {
        const now = Date.now();
        const at = now - (startedAt.current ?? now);
        setEntries(previous => [...previous, ...final.map(text => ({ text, at }))].slice(-50));
      }
      setInterim(pending.join(' '));
    };
    recognition.onerror = event => {
      if (!current()) return;
      if (event.error === 'no-speech') return;
      fail(event.error === 'not-allowed' || event.error === 'service-not-allowed'
        ? 'Live captions blocked — check browser microphone permissions'
        : 'Live captions interrupted — recording continues');
    };
    recognition.onend = () => {
      if (!current()) return;
      clearTimeout(connectionTimer);
      setListening(false);
      if (fatal) return;
      if (track.readyState !== 'live') { fail('Audio disconnected — live captions stopped'); return; }
      if (++restarts > 3) { fail('Live captions stopped — recording continues'); return; }
      setStatus('Reconnecting live captions…');
      restartTimer = setTimeout(start, 750);
    };
    const ended = () => { if (current()) { fail('Audio disconnected — live captions stopped'); recognition.abort(); } };
    track.addEventListener('ended', ended);
    start();
    return () => {
      disposed = true;
      clearTimeout(restartTimer);
      clearTimeout(connectionTimer);
      track.removeEventListener('ended', ended);
      recognition.onstart = null; recognition.onresult = null; recognition.onerror = null; recognition.onend = null;
      recognition.abort();
    };
  }, [audio, participantsConnected, meetingId, retry]);

  return { lines: entries.map(entry => entry.text), entries, interim, status, listening, micSpeaking, micConnected, participantsSpeaking, participantsConnected, error,
    retry: () => setRetry(value => value + 1) };
}

/** Elapsed time since captions started, as m:ss (or h:mm:ss). */
export function formatCaptionTime(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), sec = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}
