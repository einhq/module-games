import { Box } from '@mantine/core';
import { EmptyState, PageLoader } from '@ein/ui/components';
import { useNodeAttrs } from '@ein/ui/hooks';
import { fileUrl } from '@ein/ui/lib';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { type GameAttrs, gamePath } from '../../lib/api.ts';

/**
 * `/games/game/:name`: where a game opens from anywhere that knows it only as a node (search, the
 * finder, a link to `/archive/games/<name>`), which goes on to the page its module plays it on,
 * `<route>/<name>`, the route its module's drop-in names, in place of this one in the history.
 */
export default function OpenGame() {
  const { name = '' } = useParams();
  const navigate = useNavigate();
  const { attrs, loaded } = useNodeAttrs<GameAttrs>(gamePath(name), name !== '');
  const [missing, setMissing] = useState<string>();

  useEffect(() => {
    if (!loaded) return;
    const module = attrs?.module;
    if (!module) {
      setMissing(`There is no game ${name}.`);
      return;
    }
    let live = true;
    fetch(fileUrl(`/etc/games.d/${module}/games.json`))
      .then((response) => response.ok ? response.json() as Promise<{ route?: unknown }> : Promise.reject(new Error(`${module} is not installed`)))
      .then(({ route }) => {
        if (typeof route !== 'string') throw new Error(`${module} says no route for its games`);
        if (live) navigate(`${route}/${encodeURIComponent(name)}`, { replace: true });
      })
      .catch((error) => live && setMissing(`${name} is a game of ${module}, which cannot play it: ${error instanceof Error ? error.message : String(error)}.`));
    return () => {
      live = false;
    };
  }, [loaded, attrs, name, navigate]);

  return missing
    ? (
      <Box p='lg'>
        <EmptyState title='No such game'>{missing}</EmptyState>
      </Box>
    )
    : <PageLoader />;
}
