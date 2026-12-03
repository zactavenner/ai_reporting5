// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMeetingLiveTranscript, formatCaptionTime, type MeetingAudio } from '@/hooks/useMeetingLiveTranscript';

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onresult: ((event: { resultIndex: number; results: Array<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null;
  start = vi.fn();
  abort = vi.fn();
  constructor() { FakeRecognition.instances.push(this); }
}

function stream(id: string) {
  const track = Object.assign(new EventTarget(), { id, kind: 'audio', readyState: 'live' });
  return { track, stream: { getAudioTracks: () => [track] } as unknown as MediaStream };
}
function fixture() {
  const mic = stream('self'); const mixed = stream('mixed'); const participants = stream('participants');
  const audio: MeetingAudio = { mic: mic.stream, stream: mic.stream, participants: null };
  return { mic, mixed, participants, audio };
}
const latest = () => FakeRecognition.instances[FakeRecognition.instances.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  FakeRecognition.instances = [];
  vi.stubGlobal('SpeechRecognition', FakeRecognition);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome/143.0.0.0');
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('Live meeting transcription', () => {
  it('listens to my captured microphone and only reports listening after the service starts', () => {
    const { audio, mic } = fixture();
    const { result } = renderHook(() => useMeetingLiveTranscript(audio, 'huddle'));
    expect(latest().start).toHaveBeenCalledWith(mic.track);
    expect(result.current.listening).toBe(false);
    act(() => latest().onstart?.());
    expect(result.current.listening).toBe(true);
  });

  it('routes myself and other people through the combined audio track when call audio is added', () => {
    const { audio, mixed, participants } = fixture();
    const { result, rerender } = renderHook(({ input }) => useMeetingLiveTranscript(input, 'weekly'), { initialProps: { input: audio } });
    const micRecognition = latest();
    rerender({ input: { ...audio, stream: mixed.stream, participants: participants.stream } });
    expect(micRecognition.abort).toHaveBeenCalled();
    expect(latest().start).toHaveBeenCalledWith(mixed.track);
    expect(result.current.participantsConnected).toBe(true);
  });

  it('delivers final speech and replaces interim speech without duplicating previous results', () => {
    const { audio } = fixture();
    const { result } = renderHook(() => useMeetingLiveTranscript(audio, 'huddle'));
    act(() => latest().onresult?.({ resultIndex: 0, results: [
      { isFinal: true, 0: { transcript: 'My microphone is working.' } },
      { isFinal: false, 0: { transcript: 'Another person' } },
    ] }));
    expect(result.current.lines).toEqual(['My microphone is working.']);
    expect(result.current.interim).toBe('Another person');
    act(() => latest().onresult?.({ resultIndex: 1, results: [
      { isFinal: true, 0: { transcript: 'My microphone is working.' } },
      { isFinal: true, 0: { transcript: 'Another person is talking.' } },
    ] }));
    expect(result.current.lines).toEqual(['My microphone is working.', 'Another person is talking.']);
    expect(result.current.interim).toBe('');
  });

  it('never claims participant captions on a browser that ignores the audio track argument', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Version/18.0 Safari/605.1.15');
    const { audio, mixed, participants } = fixture();
    const input = { ...audio, stream: mixed.stream, participants: participants.stream };
    const { result } = renderHook(() => useMeetingLiveTranscript(input, 'weekly'));
    expect(FakeRecognition.instances).toHaveLength(0);
    expect(result.current.listening).toBe(false);
    expect(result.current.error).toBe(true);
  });

  it('stops recognition when recording finishes and ignores late results', () => {
    const { audio } = fixture();
    const { result, rerender } = renderHook(({ input }) => useMeetingLiveTranscript(input, 'huddle'), { initialProps: { input: audio as MeetingAudio | null } });
    const old = latest(); const late = old.onresult;
    rerender({ input: null });
    act(() => late?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'Late speech' } }] }));
    expect(old.abort).toHaveBeenCalled();
    expect(result.current.lines).toEqual([]);
    expect(result.current.listening).toBe(false);
  });

  it('shows failure without retrying denied permission automatically, then allows manual retry', () => {
    const { audio } = fixture();
    const { result } = renderHook(() => useMeetingLiveTranscript(audio, 'huddle'));
    act(() => { latest().onerror?.({ error: 'not-allowed' }); latest().onend?.(); vi.advanceTimersByTime(10000); });
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(result.current.error).toBe(true);
    expect(result.current.listening).toBe(false);
    act(() => result.current.retry());
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(latest().start).toHaveBeenCalledTimes(1);
  });

  it('resets captions when switching to a different meeting', () => {
    const { audio } = fixture();
    const { result, rerender } = renderHook(({ id }) => useMeetingLiveTranscript(audio, id), { initialProps: { id: 'client-a-meeting' } });
    act(() => latest().onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'Private meeting A' } }] }));
    rerender({ id: 'client-b-meeting' });
    expect(result.current.lines).toEqual([]);
  });

  it('returns to my mic after shared participant audio disconnects', () => {
    const { audio, mixed, participants, mic } = fixture();
    const input = { ...audio, stream: mixed.stream, participants: participants.stream };
    const { result } = renderHook(() => useMeetingLiveTranscript(input, 'weekly'));
    act(() => { participants.track.readyState = 'ended'; participants.track.dispatchEvent(new Event('ended')); });
    expect(result.current.participantsConnected).toBe(false);
    expect(latest().start).toHaveBeenLastCalledWith(mic.track);
  });

  it('bounds automatic recognition reconnect attempts', () => {
    const { audio } = fixture();
    const { result } = renderHook(() => useMeetingLiveTranscript(audio, 'huddle'));
    for (let i = 0; i < 4; i++) act(() => { latest().onend?.(); vi.advanceTimersByTime(750); });
    expect(latest().start).toHaveBeenCalledTimes(4);
    expect(result.current.error).toBe(true);
    expect(result.current.listening).toBe(false);
  });

  it('fails visibly if the browser speech service never connects', () => {
    const { audio } = fixture();
    const { result } = renderHook(() => useMeetingLiveTranscript(audio, 'huddle'));
    act(() => vi.advanceTimersByTime(10000));
    expect(result.current.error).toBe(true);
    expect(result.current.listening).toBe(false);
    expect(latest().abort).toHaveBeenCalledTimes(1);
  });
});

describe('caption timestamps', () => {
  it('formats elapsed time', () => {
    expect(formatCaptionTime(0)).toBe('0:00');
    expect(formatCaptionTime(65_400)).toBe('1:05');
    expect(formatCaptionTime(3_725_000)).toBe('1:02:05');
  });
});

import { tomorrow } from '@/components/huddle/segments/ClientLiveAssist';
describe('huddle proposed task due date', () => {
  it('defaults to tomorrow', () => {
    expect(tomorrow(new Date(2026, 11, 31, 10))).toBe('2027-01-01');
  });
});
