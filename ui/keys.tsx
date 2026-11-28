import { Box, Group, Kbd, Stack, Text, UnstyledButton } from '@mantine/core';
import { Dialog, TablerIcon } from '@ein/ui/components';
import { useEffect, useState } from 'react';
import type { GameEntry } from '../lib/api.ts';
import type { GameKeys } from './adapter.ts';

/** The widest and the narrowest the keys' panel is drawn in the header, which the title and the lines under it keep clear of. */
export const KEYS_PANEL_MAX = 560;
export const KEYS_PANEL_MIN = 440;

/** The narrowest header the keys' panel is drawn in, beside the title on its left and the buttons on its right. */
export const KEYS_PANEL_MIN_HEADER = 1100;

/** The page's fullscreen, which F11's row of the panel is the button for: whether it can be turned on now, and the toggle. */
type FullscreenButton = { disabled: boolean; toggle(): void };

/** Whether the page is likely played with a keyboard: it has a mouse, which hovers. */
export function useKeyboard(): boolean {
  const [query] = useState(() => globalThis.matchMedia?.('(hover: hover) and (pointer: fine)'));
  const [matches, setMatches] = useState(query?.matches ?? true);
  useEffect(() => {
    if (!query) return;
    const onChange = () => setMatches(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** A ref to give an element, and its width as it changes: 0 while no element has it, also one drawn after the first render. */
export function useWidth(): [(node: HTMLElement | null) => void, number] {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!node) return setWidth(0);
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, width];
}

/**
 * The game's keys beside its controller's, a row each: the module's (`GameKeys.shortcuts`), then
 * F11 Fullscreen, whose row is a button for it when `fullscreen` is given.
 */
function KeyRows({ keys, fullscreen }: { keys: GameKeys<never>; fullscreen?: FullscreenButton }) {
  const rows = [...keys.shortcuts ?? [], { key: 'F11', icon: 'maximize', label: 'Fullscreen' }];
  return (
    <Stack gap={4} data-game-key-rows>
      {rows.map(({ key, icon, label }) => {
        const row = (
          <Group gap={8} wrap='nowrap' px={6} py={4}>
            <Kbd size='xs' miw={34} ta='center'>{key}</Kbd>
            <TablerIcon name={icon} size={16} />
            <Text size='xs' c='gray.2' style={{ whiteSpace: 'nowrap' }}>{label}</Text>
          </Group>
        );
        if (key !== 'F11' || !fullscreen) return <div key={key}>{row}</div>;
        return (
          <UnstyledButton
            key={key}
            onClick={fullscreen.toggle}
            disabled={fullscreen.disabled}
            title={fullscreen.disabled ? 'Fullscreen, once the game runs' : 'Fullscreen'}
            className='games-key-button'
            style={{ borderRadius: 'var(--mantine-radius-sm)', opacity: fullscreen.disabled ? 0.5 : 1 }}
            data-game-fullscreen
          >
            {row}
          </UnstyledButton>
        );
      })}
      <style>{'.games-key-button:not(:disabled):hover { background: rgba(255, 255, 255, 0.1); }'}</style>
    </Stack>
  );
}

/**
 * The keys' panel, `width` wide, which the page stands in its header: the game's controller with the
 * player's keys on it, to look at, a divider, and the rows of the other keys, F11's the fullscreen
 * button. A dark panel of its own, so it reads over any cover.
 */
export function KeysPanel<G extends GameEntry>({ keys, game, width, fullscreen }: { keys: GameKeys<G>; game: G; width: number; fullscreen: FullscreenButton }) {
  const { Pad } = keys;
  return (
    <Box
      data-game-keys-panel
      style={{
        width,
        display: 'flex',
        alignItems: 'center',
        gap: 14,
        padding: '8px 14px',
        borderRadius: 12,
        background: 'rgba(12, 12, 16, 0.68)',
        backdropFilter: 'blur(6px)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.35)',
      }}
    >
      <Box style={{ flex: 1, minWidth: 0 }}>
        <Pad game={game} editable={false} />
      </Box>
      <Box style={{ alignSelf: 'stretch', width: 1, margin: '4px 0', background: 'rgba(255, 255, 255, 0.16)' }} />
      <KeyRows keys={keys as GameKeys<never>} fullscreen={fullscreen} />
    </Box>
  );
}

/** Keys, which ⋮ opens: the game's controller, to change the keys in, and the rows of the other keys. */
export function KeysDialog<G extends GameEntry>({ keys, game, opened, onClose }: { keys: GameKeys<G>; game: G; opened: boolean; onClose(): void }) {
  const { Pad } = keys;
  return (
    <Dialog opened={opened} onClose={onClose} title='Keys' icon='keyboard' size='md'>
      <Stack gap='md' data-game-keys-dialog>
        <Pad game={game} editable />
        <Group justify='center'>
          <KeyRows keys={keys as GameKeys<never>} />
        </Group>
      </Stack>
    </Dialog>
  );
}
