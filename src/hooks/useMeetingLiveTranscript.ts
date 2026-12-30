import { useEffect, useRef, useState } from 'react';
import { joinTinyasrWords, startTinyasrLive, type TinyasrEvent } from '@/lib/tinyasrLive';

export interface MeetingAudio {
  stream: MediaStream;
  mic: MediaStream;
  participants: MediaStream | null;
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
    const participantsLive = !!audio.participants?.getAudioTracks().some(candidate => candidate.readyState === 'live');
    const stream = participantsLive ? audio.stream : audio.mic;
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== 'live') {
      setStatus('Microphone disconnected'); setError(true); return;
    }
    let disposed = false;
    const current = () => !disposed && session.current === generation;
    const fail = (message: string) => {
      if (!current()) return;
      setListening(false); setError(true); setStatus(message);
    };
    const onEvents = (events: TinyasrEvent[]) => {
      if (!current()) return;
      const final: string[] = [];
      let pending = '';
      for (const event of events) {
        if (event.type === 'commit') {
          const text = joinTinyasrWords(event.words);
          if (text) final.push(text);
        } else if (event.type === 'partial') {
          pending = joinTinyasrWords([...(event.open || []), ...(event.tail || [])]);
        }
      }
      if (final.length) {
        const now = Date.now();
        const at = now - (startedAt.current ?? now);
        setEntries(previous => [...previous, ...final.map(text => ({ text, at }))].slice(-50));
      }
      setInterim(pending);
    };
    setStatus('Loading on-device captions…');
    let live: { stop: () => void } | null = null;
    try {
      live = startTinyasrLive(stream, {
        onStatus: text => { if (current()) setStatus(text); },
        onReady: () => {
          if (!current()) return;
          if (startedAt.current === null) startedAt.current = Date.now();
          setListening(true); setError(false); setStatus('Listening · on-device');
        },
        onEvents,
        onError: message => fail(message || 'Live captions interrupted — recording continues'),
      });
    } catch {
      fail('Live captions require a modern browser with WebAssembly');
    }
    const ended = () => fail('Audio disconnected — live captions stopped');
    track.addEventListener('ended', ended);
    return () => {
      disposed = true;
      track.removeEventListener('ended', ended);
      live?.stop();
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
