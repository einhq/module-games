import { fileUrl } from '@ein/ui/lib';
import type { MusicSink, Sound } from './adapter.ts';

/** Frames the effects are asked for at a time: about 43 ms at 48 kHz, inside the 100 ms an engine typically mixes ahead. */
const MIX_FRAMES = 2048;

/**
 * Open a game's sound on Web Audio (`Sound`). Call it from the click that starts the game: a
 * browser lets a page make sound only after the person has done something on it.
 *
 * Everything goes through one gain, `output`, which muting sets to nothing. The effects an engine
 * mixes itself are pulled by a processor node as it needs them. Music from files is one track at a
 * time, an audio element playing the track's file through a gain of its own, at the volume the game
 * sets; a track the browser cannot play is silence, as one without a file is.
 */
export function openSound(): Sound {
  const context = new AudioContext();
  const output = context.createGain();
  output.connect(context.destination);
  let processor: ScriptProcessorNode | undefined;
  let track: HTMLAudioElement | undefined;
  // Whether the game has the music paused, which the page's holding must not undo.
  let paused = false;
  const musicGain = context.createGain();
  musicGain.connect(output);

  const stopTrack = () => {
    if (!track) return;
    track.pause();
    track.removeAttribute('src');
    track.load();
    track = undefined;
  };

  return {
    context,
    output,
    effects(render) {
      // A ScriptProcessorNode runs on the page's own thread, where the engine is: an AudioWorklet
      // would need the engine on the audio thread too.
      processor = context.createScriptProcessor(MIX_FRAMES, 0, 2);
      processor.onaudioprocess = (event) => render(event.outputBuffer.getChannelData(0), event.outputBuffer.getChannelData(1));
      processor.connect(output);
    },
    music(folder, tracks): MusicSink {
      return {
        play(number, looping) {
          stopTrack();
          paused = false;
          const file = tracks[number];
          if (!file) return;
          const audio = new Audio(fileUrl(`${folder}/${file}`));
          audio.loop = looping;
          audio.onerror = () => {
            if (track === audio) stopTrack();
          };
          context.createMediaElementSource(audio).connect(musicGain);
          track = audio;
          void audio.play().catch(() => undefined);
        },
        stop: stopTrack,
        pause(pause) {
          paused = pause;
          if (pause) track?.pause();
          else void track?.play().catch(() => undefined);
        },
        volume(level) {
          musicGain.gain.value = level;
        },
      };
    },
    muted: () => output.gain.value === 0,
    setMuted(muted) {
      output.gain.value = muted ? 0 : 1;
    },
    hold(held) {
      if (held) {
        void context.suspend();
        track?.pause();
      } else {
        void context.resume();
        if (!paused) void track?.play().catch(() => undefined);
      }
    },
    close() {
      stopTrack();
      if (processor) {
        processor.onaudioprocess = null;
        processor.disconnect();
      }
      void context.close();
    },
  };
}
