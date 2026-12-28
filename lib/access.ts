/**
 * Who reads what is in a game. What is made in one takes the game's access, but what is moved in keeps
 * its own, so `takeGameAccess` and `closeToOthers` settle it; the latter also closes what is stored
 * to whoever is not signed in, which 0.4.5 is the last release to have left open to them.
 */
import { ADMIN_ACCESS, type Command, isLinkUid, type Node, type NodeChildEntry, type NodeEntry, NodeNotFoundError, type NodeProps } from '@ein/client';

type AccessList = NonNullable<NodeProps['acl']>;

/** Everyone else's reading and writing, whoever is not signed in among them. */
const OTHERS = 0o006;

/** The attribute of a node that keeps its own access against changes made further up (`access-set --pin`). */
const PINNED_ATTR = 'accessPinned';

/** How many nodes of a folder are looked through, with all that is below them, before the next: what is held in memory at once. */
const PAGE = 500;

/** The share links that `acl` lets read. A store answers a node without a list with null. */
const readingLinks = (acl?: AccessList | null): AccessList => (acl ?? []).filter((entry) => isLinkUid(entry.uid) && entry.mode & 0o4);

/**
 * Whom the servers folder of a game with the access `game` is open to beside the group `everyone`: each
 * account, group and share link the game lets read. Accounts and groups host there too; a link only reads.
 */
export const serversAccess = ({ mode, gid, acl }: NodeProps, everyone: number): AccessList => {
  const list = (acl ?? []).filter((entry) => entry.mode & 0o4).map((entry) => ({ ...entry, mode: isLinkUid(entry.uid) ? 0o5 : 0o7 }));
  if (gid !== everyone && mode & 0o040 && !list.some((entry) => entry.gid === gid)) list.push({ gid, mode: 0o7 });
  return list.filter((entry) => entry.gid !== everyone);
};

/**
 * The access `props` with everyone else's reading and writing taken away: what they had is given to
 * the group `everyone`, which everyone with an account is in, and `links`, the share links that open
 * the folder the node is in, are let in beside those it has. Undefined when everyone else has neither.
 */
const closed = ({ mode, gid, ...own }: NodeProps, everyone: number, links: AccessList): Pick<NodeProps, 'mode' | 'acl'> | undefined => {
  if (!(mode & OTHERS)) return undefined;
  const acl = own.acl ?? [];
  const had = mode & 0o007;
  let list = [...acl, ...links.filter((link) => !acl.some((entry) => entry.uid === link.uid))];
  if (gid !== everyone) {
    list = list.some((entry) => entry.gid === everyone)
      ? list.map((entry) => entry.gid === everyone ? { ...entry, mode: entry.mode | had } : entry)
      : [...list, { gid: everyone, mode: had }];
  }
  return { mode: (gid === everyone ? mode | had << 3 : mode) & ~OTHERS, ...(list.length ? { acl: list } : {}) };
};

/** How many nodes everyone else could read or write; and of what could not be closed, or looked through, how much there is and the first. */
type Closed = { open: number; left: number; why?: string };

/**
 * Take reading and writing from everyone else, whoever is not signed in among them, on the folder
 * at `root` and all below it, or only count them without `apply`.
 * The folder's group, which everyone with an account is in, gets what everyone else had, and a share
 * link that opens the folder a node is in reads the node still, unless that is pinned. Softlinks are
 * left: what one grants is its target's to say. What is mounted in the folder is closed too, where
 * that takes nothing from who has an account: a host folder or an SFTP server keeps no access lists.
 * What cannot be closed is passed over and told of in the answer. Interrupted, it stops between
 * batches, and run again it does the rest.
 */
export const closeToOthers = async (cmd: Command, root: string, apply: boolean): Promise<Closed> => {
  const { vfs } = cmd.sys;
  const top = await vfs.resolveEntry(ADMIN_ACCESS, root);
  const topNode = await vfs.get(ADMIN_ACCESS, top);
  const everyone = topNode.props.gid;
  const mounts = new Set(vfs.mounts(ADMIN_ACCESS).map((mount) => mount.point.absPath));
  // An id is one node's only in the VFS it is in.
  const seen = new Map<NodeEntry['vfs'], Set<string>>();
  /** Whether a VFS keeps the access list a node is given, once one was. */
  const keepsLists = new Map<NodeEntry['vfs'], boolean>();
  const answer: Closed = { open: 0, left: 0 };
  /** Pass over the node at `path`; one removed meanwhile is open to nobody. */
  const leave = (path: string, reason: unknown) => {
    if (reason instanceof NodeNotFoundError) return;
    answer.left++;
    answer.why ??= `${path}: ${reason instanceof Error ? reason.message : reason}`;
  };

  type Change = { ref: NodeEntry; props: Pick<NodeProps, 'mode' | 'acl'> };

  /**
   * Whether `change` leaves who has an account what they have. The access list is written alone the
   * first time one is given in a VFS, to see it kept before everyone else's bits are taken.
   */
  const isKept = async ({ ref, props: { acl } }: Change): Promise<boolean> => {
    if (!acl) return true;
    let keeps = keepsLists.get(ref.vfs);
    if (keeps === undefined) {
      const [outcome] = await vfs.updateEach(ADMIN_ACCESS, [{ ref, props: { acl } }]);
      if (outcome.status === 'rejected') throw outcome.reason;
      keeps = Boolean(outcome.value.props.acl?.length);
      keepsLists.set(ref.vfs, keeps);
    }
    return keeps;
  };

  /** Write `changes`, passing over those that cannot be. */
  const write = async (changes: Change[]): Promise<void> => {
    const writable: Change[] = [];
    for (const change of changes) {
      try {
        if (await isKept(change)) writable.push(change);
        else leave(change.ref.absPath, 'what it is mounted from keeps no access lists, so it has to be closed there');
      } catch (error) {
        leave(change.ref.absPath, error);
      }
    }
    for (const [at, outcome] of (await vfs.updateEach(ADMIN_ACCESS, writable)).entries()) {
      const { absPath } = writable[at].ref;
      if (outcome.status === 'rejected') leave(absPath, outcome.reason);
      else if (outcome.value.props.mode & OTHERS) leave(absPath, 'what it is mounted from did not let its mode be changed');
    }
  };

  type Folder = { entry: NodeEntry; links: AccessList };
  type Found = { entry: NodeEntry; node: Node; childCount: number; links: AccessList };

  /** Close the nodes `found`, which `links` of the folder each is in read; answers those among them to look through. */
  const close = async (found: Found[]): Promise<Folder[]> => {
    const next: Folder[] = [];
    const changes: Change[] = [];
    for (const { entry, node: { props, attrs }, childCount, links } of found) {
      if (props.softlink !== undefined) continue;
      const ids = seen.get(entry.vfs) ?? new Set();
      seen.set(entry.vfs, ids);
      // A node may be in more than one folder.
      if (ids.has(entry.id)) continue;
      ids.add(entry.id);
      const change = closed(props, everyone, attrs[PINNED_ATTR] === true ? [] : links);
      if (change) changes.push({ ref: entry, props: change });
      // What is made in a node before it is closed takes the access it had, its thumbnails say, so
      // each one closed is looked through afterwards, one that was empty too.
      if (childCount > 0 || (apply && change)) next.push({ entry, links: readingLinks(change?.acl ?? props.acl) });
    }
    answer.open += changes.length;
    if (apply) await write(changes);
    return next;
  };

  /** What is in `folder`, as it was listed; what is mounted in it is another VFS's. */
  const inside = async ({ entry: folder, links }: Folder, listing: NodeChildEntry[]): Promise<Found[]> => {
    const found: Found[] = [];
    for (const { name, node, childCount } of listing) {
      const absPath = `${folder.absPath}/${name}`;
      if (!mounts.has(absPath)) {
        const vfsAbsPath = `${folder.vfsAbsPath === '/' ? '' : folder.vfsAbsPath}/${name}`;
        found.push({ entry: { id: node.id, vfs: folder.vfs, vfsAbsPath, absPath }, node, childCount, links });
        continue;
      }
      try {
        // A mount whose storage is away is listed as empty: only the mount says so.
        const entry = await vfs.resolveEntry(ADMIN_ACCESS, absPath);
        found.push({ entry, node: await vfs.get(ADMIN_ACCESS, entry), childCount: await vfs.childCount(ADMIN_ACCESS, entry), links });
      } catch (error) {
        leave(absPath, `what is mounted there cannot be read: ${error instanceof Error ? error.message : error}`);
      }
    }
    return found;
  };

  await close([{ entry: top, node: topNode, childCount: 0, links: [] }]);
  for (let after: string | undefined, more = true; more && !cmd.interrupted;) {
    const page = await vfs.children(ADMIN_ACCESS, top, { page: { limit: PAGE, after } });
    let folders = await close(await inside({ entry: top, links: readingLinks(topNode.props.acl) }, page));
    while (folders.length > 0 && !cmd.interrupted) {
      const some = folders.splice(0, PAGE);
      const found: Found[] = [];
      const refs = some.map((folder) => folder.entry);
      // Up to core 0.3.18 one mount that is gone refuses the whole batch: each is listed alone then, and only the folder that holds it is passed over.
      const listings = await vfs.childrenMany(ADMIN_ACCESS, refs).catch(() => Promise.allSettled(refs.map((ref) => vfs.children(ADMIN_ACCESS, ref))));
      for (const [at, listing] of listings.entries()) {
        if (listing.status === 'fulfilled') found.push(...await inside(some[at], listing.value));
        else {
          const { absPath } = some[at].entry;
          // What is not found may be a mount in it, with the folder there still, as is one whose storage does not answer.
          const isThere = await vfs.exists(ADMIN_ACCESS, absPath).catch(() => true);
          if (isThere) leave(absPath, `it cannot be listed: ${listing.reason instanceof Error ? listing.reason.message : listing.reason}`);
        }
      }
      folders = [...await close(found), ...folders];
    }
    after = page.at(-1)?.name;
    more = page.length === PAGE;
  }
  return answer;
};

/**
 * Give what is in the game at `path`, as a fetch moved it in, the game's own access: its group's to
 * play and change, and its share links' to read, whoever fetched it. Softlinks are left as they are.
 */
export const takeGameAccess = async (cmd: Command, path: string): Promise<void> => {
  const { vfs } = cmd.sys;
  const { gid, mode, acl } = (await vfs.get(ADMIN_ACCESS, path)).props;
  const give = async (folder: string): Promise<void> => {
    for (const { name, node, childCount } of await vfs.children(ADMIN_ACCESS, folder)) {
      if (node.props.softlink !== undefined) continue;
      await vfs.update(ADMIN_ACCESS, `${folder}/${name}`, { props: { gid, mode, acl: acl ?? [] } });
      if (childCount > 0) await give(`${folder}/${name}`);
    }
  };
  await give(path);
};
