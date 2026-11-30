import { TablerIcon } from '@ein/ui/components';
import { UnstyledButton } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import type { RunningGame } from './adapter.ts';
import { typedChange, Typist } from './typist.ts';

/**
 * The phone's keyboard for a game played on a touch screen, which has no keys of its own to type a
 * name, a saved game's or a chat line with (`GameTouch.keyboard`): a button shows it and hides it, and
 * while the game says it waits for text (`RunningGame.typing`) it comes up by itself and goes again
 * after. The keyboard types into a field of the page's, unseen, whose changes reach the game as the
 * keys of a US keyboard (`Typist`): a phone's keyboard composes words and corrects them in the field,
 * and says little of its keys, so what the field gains is typed and what it loses is erased.
 */

/** What the field holds with nothing typed: Backspace always has something to take, which then goes to the game. */
const RESTING = '  ';

/** How long the field grows before it is emptied again, in characters. */
const LONGEST = 64;

/** How often the game is asked whether it waits for text, in milliseconds. */
const TYPING_MS = 150;

/** How much of the window a phone's keyboard takes at least, which tells it is up. */
const KEYBOARD_SHARE = 0.15;

/** Whether the browser's visual viewport leaves out the bottom of the window, as a phone's keyboard takes it. */
function viewportShort(): boolean {
  const viewport = globalThis.visualViewport;
  return !!viewport && viewport.height < innerHeight * (1 - KEYBOARD_SHARE);
}

/**
 * The button that shows and hides the phone's keyboard for `running`, and the field it types into,
 * which bring it up by themselves while the game waits for text.
 */
export function TouchKeyboard({ running }: { running: RunningGame }) {
  const field = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  // Whether the keyboard is up: from when its field takes the focus until it loses it, or the
  // viewport grows back as the player puts the keyboard away with the phone's own button. A browser
  // that lays the keyboard over the page leaves the viewport as it is.
  const up = useRef(false);

  useEffect(() => {
    const input = field.current;
    if (!input) return;
    const typist = new Typist((pressed, code) => running.key(pressed, code));
    let shown = RESTING;
    let composing = false;
    const rest = () => {
      input.value = shown = RESTING;
      input.setSelectionRange(RESTING.length, RESTING.length);
    };
    rest();
    const onInput = () => {
      const { erase, text } = typedChange(shown, input.value);
      shown = input.value;
      typist.press('Backspace', erase);
      typist.type(text);
      if (!composing && (shown.length < RESTING.length || shown.length > LONGEST)) rest();
    };
    // Enter types no character in a field of one line: it goes to the game as its key, unless the
    // page handed it to the game already, the keyboard having named its key.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      typist.press('Enter');
      if (!composing) rest();
    };
    const onCompositionStart = () => composing = true;
    const onCompositionEnd = () => composing = false;
    // Each time the keyboard comes up it types afresh, the field's words being what the game had.
    const onFocus = () => {
      rest();
      up.current = true;
      setOpen(true);
    };
    const onBlur = () => {
      up.current = false;
      setOpen(false);
    };
    let short = viewportShort();
    const onResize = () => {
      const now = viewportShort();
      if (now === short) return;
      short = now;
      if (document.activeElement !== input) return;
      up.current = now;
      setOpen(now);
    };
    globalThis.visualViewport?.addEventListener('resize', onResize);
    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onKeyDown);
    input.addEventListener('compositionstart', onCompositionStart);
    input.addEventListener('compositionend', onCompositionEnd);
    input.addEventListener('focus', onFocus);
    input.addEventListener('blur', onBlur);
    // The keyboard comes up as the game starts waiting for text, a tap having just opened its
    // field, and goes as it stops; in between the player may hide it or show it.
    let waited = false;
    const watch = running.typing && setInterval(() => {
      const waits = running.typing?.() ?? false;
      if (waits === waited) return;
      waited = waits;
      if (waits) input.focus({ preventScroll: true });
      else input.blur();
    }, TYPING_MS);
    return () => {
      clearInterval(watch);
      typist.stop();
      input.removeEventListener('input', onInput);
      input.removeEventListener('keydown', onKeyDown);
      input.removeEventListener('compositionstart', onCompositionStart);
      input.removeEventListener('compositionend', onCompositionEnd);
      input.removeEventListener('focus', onFocus);
      input.removeEventListener('blur', onBlur);
      globalThis.visualViewport?.removeEventListener('resize', onResize);
      input.blur();
    };
  }, [running]);

  // Shown already, a tap hides it; hidden, even with its field still focused after the player put it
  // away with the phone's own button, a tap brings it up. The tap is a click, in which a browser lets
  // a page bring the keyboard up, and the button never takes the focus from the field.
  const toggle = () => {
    const input = field.current;
    if (!input) return;
    if (document.activeElement === input && up.current) return input.blur();
    input.blur();
    input.focus({ preventScroll: true });
  };

  return (
    <>
      <input
        ref={field}
        type='text'
        aria-label='Text for the game'
        autoComplete='off'
        autoCapitalize='none'
        autoCorrect='off'
        spellCheck={false}
        enterKeyHint='enter'
        tabIndex={-1}
        data-game-typing
        // Unseen at the top of the screen, which the browser keeps in view as the keyboard comes up; a
        // font of 16 pixels keeps Safari from zooming into it.
        style={{ position: 'absolute', top: 0, left: '50%', width: 1, height: 1, opacity: 0, border: 0, padding: 0, fontSize: 16, pointerEvents: 'none' }}
      />
      <UnstyledButton
        onPointerDown={(event) => event.preventDefault()}
        onClick={toggle}
        aria-label={open ? 'Hide the keyboard' : 'Show the keyboard'}
        aria-pressed={open}
        data-game-keyboard
        style={{
          width: 40,
          height: 40,
          borderRadius: '50%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: open ? 'rgba(255, 255, 255, 0.3)' : 'rgba(0, 0, 0, 0.35)',
          border: '1px solid rgba(255, 255, 255, 0.45)',
        }}
      >
        <TablerIcon name={open ? 'keyboard-off' : 'keyboard'} size={20} color='rgba(255, 255, 255, 0.85)' />
      </UnstyledButton>
    </>
  );
}
