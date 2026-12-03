import { useEffect, useRef } from 'react';
import { Mic, Users, RefreshCw, AudioLines } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useMeetingLiveTranscript, formatCaptionTime, type MeetingAudio } from '@/hooks/useMeetingLiveTranscript';

type LiveTranscript = ReturnType<typeof useMeetingLiveTranscript>;

export function MeetingLiveTranscript({ audio, meetingId, transcript: shared }: { audio: MeetingAudio | null; meetingId?: string; transcript?: LiveTranscript }) {
  const own = useMeetingLiveTranscript(shared ? null : audio, meetingId);
  const transcript = shared ?? own;
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [transcript.lines, transcript.interim]);

  return (
    <section aria-label="Live meeting transcription" className="w-full min-w-0 border-t border-border pt-3 text-sm">
      <div className="mx-auto max-w-5xl space-y-2">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <span className="inline-flex items-center gap-2 font-medium"><AudioLines className="h-4 w-4 text-primary" />Live transcription</span>
          <span role="status" className={`text-xs ${transcript.error ? 'text-destructive' : 'text-muted-foreground'}`}>
            {transcript.status}
          </span>
          {transcript.error && audio && <Button size="sm" variant="ghost" onClick={transcript.retry} aria-label="Retry live transcription"><RefreshCw className="mr-1 h-3 w-3" />Retry</Button>}
          <div className="ml-auto flex flex-wrap items-center gap-4 text-xs">
            <span className={`inline-flex items-center gap-1.5 ${transcript.micSpeaking ? 'text-primary' : 'text-muted-foreground'}`}>
              <Mic className="h-3.5 w-3.5" />You · {transcript.micConnected ? transcript.micSpeaking ? 'Audio detected' : 'Mic on' : 'Mic off'}
            </span>
            <span className={`inline-flex items-center gap-1.5 ${transcript.participantsSpeaking ? 'text-primary' : 'text-muted-foreground'}`}>
              <Users className="h-3.5 w-3.5" />Participants · {transcript.participantsConnected ? transcript.participantsSpeaking ? 'Audio detected' : 'Call audio on' : 'Call audio off'}
            </span>
          </div>
        </div>
        <div ref={scroll} role="log" aria-live="polite" aria-relevant="additions text" className="h-20 overflow-y-auto break-words text-foreground leading-relaxed">
          {transcript.entries.map((entry, index) => (
            <p key={index} className="flex gap-3"><time className="w-12 shrink-0 tabular-nums text-xs leading-relaxed text-muted-foreground">{formatCaptionTime(entry.at)}</time><span>{entry.text}</span></p>
          ))}
          {transcript.interim && <p className="flex gap-3 text-muted-foreground"><span className="w-12 shrink-0 text-xs">…</span><span>{transcript.interim}</span></p>}
          {!transcript.lines.length && !transcript.interim && <p className="text-muted-foreground">{transcript.listening ? 'Waiting for speech…' : 'No live captions yet.'}</p>}
        </div>
      </div>
    </section>
  );
}