// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMeetingLiveTranscript, formatCaptionTime, type MeetingAudio } from '@/hooks/useMeetingLiveTranscript';
import { joinTinyasrWords } from '@/lib/tinyasrLive';

const fake = vi.hoisted(() => ({ sessions: [] as any[] }));
vi.mock('@/lib/tinyasrLive', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tinyasrLive')>('@/lib/tinyasrLive');
  return {
    ...actual,
    startTinyasrLive: vi.fn((stream: MediaStream, callbacks: any) => {
      const session = { stream, callbacks, stop: vi.fn() };
      fake.sessions.push(session);
      return session;
    }),
  };
});

function stream(id: string) {
  const track = Object.assign(new EventTarget(), { id, kind: 'audio', readyState: 'live' });
  return { track, stream: { getAudioTracks: () => [track] } as unknown as MediaStream };
}
function fixture() {
  const mic = stream('self'); const mixed = stream('mixed'); const participants = stream('participants');
  const audio: MeetingAudio = { mic: mic.stream, stream: mic.stream, participants: null };
  return { mic, mixed, participants, audio };
}
const latest = () => fake.sessions[fake.sessions.length - 1];

beforeEach(() => { fake.sessions = []; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('Live meeting transcription with tinyasr', () => {
  it('uses the captured microphone and only reports listening after the on-device session starts', () => {
    const { audio } = fixture();
    const { result } = renderHook(() => useMeetingLiveTranscript(audio, 'huddle'));
    expect(latest().stream).toBe(audio.mic);
    expect(result.current.listening).toBe(false);
    act(() => latest().callbacks.onReady());
    expect(result.current.listening).toBe(true);
    expect(result.current.status).toBe('Listening · on-device');
  });

  it('routes myself and other people through the combined audio stream when call audio is added', () => {
    const { audio, mixed, participants } = fixture();
    const { result, rerender } = renderHook(({ input }) => useMeetingLiveTranscript(input, 'weekly'), { initialProps: { input: audio } });
    const first = latest();
    rerender({ input: { ...audio, stream: mixed.stream, participants: participants.stream } });
    expect(first.stop).toHaveBeenCalled();
    expect(latest().stream).toBe(mixed.stream);
    expect(result.current.participantsConnected).toBe(true);
  });

  it('delivers committed speech and replaces partial speech without duplicating previous results', () => {
    const { audio } = fixture();
    const { result } = renderHook(() => useMeetingLiveTranscript(audio, 'huddle'));
    act(() => latest().callbacks.onEvents([
      { type: 'commit', words: [{ text: 'My' }, { text: 'microphone' }, { text: 'is' }, { text: 'working.' }] },
      { type: 'partial', open: [{ text: 'Another' }], tail: [{ text: 'person' }] },
    ]));
    expect(result.current.lines).toEqual(['My microphone is working.']);
    expect(result.current.interim).toBe('Another person');
    act(() => latest().callbacks.onEvents([
      { type: 'commit', words: [{ text: 'Another' }, { text: 'person' }, { text: 'is' }, { text: 'talking.' }] },
    ]));
    expect(result.current.lines).toEqual(['My microphone is working.', 'Another person is talking.']);
    expect(result.current.interim).toBe('');
  });

  it('stops recognition when recording finishes and ignores late results', () => {
    const { audio } = fixture();
    const { result, rerender } = renderHook(({ input }) => useMeetingLiveTranscript(input, 'huddle'), { initialProps: { input: audio as MeetingAudio | null } });
    const old = latest();
    rerender({ input: null });
    act(() => old.callbacks.onEvents([{ type: 'commit', words: [{ text: 'Late speech' }] }]));
    expect(old.stop).toHaveBeenCalled();
    expect(result.current.lines).toEqual([]);
    expect(result.current.listening).toBe(false);
  });

  it('shows failure without retrying automatically, then allows manual retry', () => {
    const { audio } = fixture();
    const { result } = renderHook(() => useMeetingLiveTranscript(audio, 'huddle'));
    act(() => latest().callbacks.onError('Speech model failed to load'));
    expect(result.current.error).toBe(true);
    expect(result.current.listening).toBe(false);
    expect(fake.sessions).toHaveLength(1);
    act(() => result.current.retry());
    expect(fake.sessions).toHaveLength(2);
  });

  it('resets captions when switching to a different meeting', () => {
    const { audio } = fixture();
    const { result, rerender } = renderHook(({ id }) => useMeetingLiveTranscript(audio, id), { initialProps: { id: 'client-a-meeting' } });
    act(() => latest().callbacks.onEvents([{ type: 'commit', words: [{ text: 'Private meeting A' }] }]));
    rerender({ id: 'client-b-meeting' });
    expect(result.current.lines).toEqual([]);
  });

  it('returns to my mic after shared participant audio disconnects', () => {
    const { audio, mixed, participants } = fixture();
    const input = { ...audio, stream: mixed.stream, participants: participants.stream };
    const { result } = renderHook(() => useMeetingLiveTranscript(input, 'weekly'));
    act(() => { participants.track.readyState = 'ended'; participants.track.dispatchEvent(new Event('ended')); });
    expect(result.current.participantsConnected).toBe(false);
    expect(latest().stream).toBe(audio.mic);
  });

  it('keeps tinyasr word joining and punctuation intact', () => {
    expect(joinTinyasrWords([{ text: 'Hello' }, { text: ',', join: true }, { text: 'world' }, { text: '.', join: true }])).toBe('Hello, world.');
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
