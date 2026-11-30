/**
 * The browser's physical keys (`KeyboardEvent.code`) as a game's drawing names them, and the
 * characters they type on a US keyboard, as a game whose fields are typed into is given them with
 * each key.
 */

/** The keys named by something shorter than their code on a key cap. */
const LABELS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: '⏎',
  NumpadEnter: '⏎',
  Space: 'Space',
  ShiftLeft: '⇧',
  ShiftRight: '⇧',
  ControlLeft: 'Ctrl',
  ControlRight: 'Ctrl',
  AltLeft: 'Alt',
  AltRight: 'Alt',
  Backspace: '⌫',
  Tab: '⇥',
  Escape: 'Esc',
  CapsLock: 'Caps',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Insert: 'Ins',
  Delete: 'Del',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  IntlBackslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
};

/** A key's name short enough for a key cap: `W` for `KeyW`, `↑` for `ArrowUp`, `Ctrl`, `N8` for `Numpad8`. */
export function keyLabel(code: string): string {
  if (code in LABELS) return LABELS[code];
  const key = /^(?:Key|Digit)(.)$/.exec(code);
  if (key) return key[1];
  const numpad = /^Numpad(.+)$/.exec(code);
  if (numpad) return `N${numpad[1].slice(0, 3)}`;
  return code.slice(0, 5);
}

/** A key's name in full, for a tooltip and a line under the drawing: `W`, `up arrow`, `right Shift`, `numpad 8`, `Enter`. */
export function keyName(code: string): string {
  const arrow = /^Arrow(Up|Down|Left|Right)$/.exec(code);
  if (arrow) return `${arrow[1].toLowerCase()} arrow`;
  const side = /^(Shift|Control|Alt|Meta)(Left|Right)$/.exec(code);
  if (side) return `${side[2].toLowerCase()} ${side[1] === 'Control' ? 'Ctrl' : side[1]}`;
  const key = /^(?:Key|Digit)(.)$/.exec(code);
  if (key) return key[1];
  const numpad = /^Numpad(.+)$/.exec(code);
  if (numpad) return `numpad ${numpad[1]}`;
  const label = LABELS[code];
  return label?.length === 1 && !/[⏎⇧⌫⇥]/.test(label) ? label : code;
}

/** The characters the keys type, unshifted and shifted, on a US keyboard, beside the letters. */
const TYPED: Record<string, [string, string]> = {
  Space: [' ', ' '],
  Minus: ['-', '_'],
  Equal: ['=', '+'],
  BracketLeft: ['[', '{'],
  BracketRight: [']', '}'],
  Backslash: ['\\', '|'],
  Semicolon: [';', ':'],
  Quote: ["'", '"'],
  Comma: [',', '<'],
  Period: ['.', '>'],
  Slash: ['/', '?'],
  Digit1: ['1', '!'],
  Digit2: ['2', '@'],
  Digit3: ['3', '#'],
  Digit4: ['4', '$'],
  Digit5: ['5', '%'],
  Digit6: ['6', '^'],
  Digit7: ['7', '&'],
  Digit8: ['8', '*'],
  Digit9: ['9', '('],
  Digit0: ['0', ')'],
};

/**
 * The character a physical key types on a US keyboard, as the keys are read whatever the layout,
 * with Shift held or not. Undefined for a key that types nothing: the keypad's, Backspace, Enter,
 * and the key under Escape, which games keep for their console.
 */
export function typedCharacter(code: string, shift: boolean): string | undefined {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return shift ? letter[1] : letter[1].toLowerCase();
  return TYPED[code]?.[shift ? 1 : 0];
}

/** The key and Shift that type each character on a US keyboard, beside the letters: the inverse of `TYPED`. */
const TYPING = new Map<string, { code: string; shift: boolean }>(
  Object.entries(TYPED).flatMap(([code, [plain, shifted]]) => [[shifted, { code, shift: true }], [plain, { code, shift: false }]]),
);

/**
 * The keys that type `character` on a US keyboard, Shift first where it takes it: `['ShiftLeft',
 * 'KeyA']` for `A`. A letter with an accent is typed as the letter alone (é as e), as such a keyboard
 * has no key for it; undefined for a character no key types.
 */
export function typingKeys(character: string): string[] | undefined {
  const plain = character.normalize('NFD').replace(/\p{M}/gu, '');
  if (/^[a-z]$/.test(plain)) return [`Key${plain.toUpperCase()}`];
  if (/^[A-Z]$/.test(plain)) return ['ShiftLeft', `Key${plain}`];
  const key = TYPING.get(plain);
  return key && (key.shift ? ['ShiftLeft', key.code] : [key.code]);
}
