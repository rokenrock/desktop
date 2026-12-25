import {
  Repository,
  ILocalRepositoryState,
  nameOf,
  isRepositoryWithGitHubRepository,
  RepositoryWithGitHubRepository,
  getRepositoryAccountIdentity,
} from '../../models/repository'
import { CloningRepository } from '../../models/cloning-repository'
import { getHTMLURL } from '../../lib/api'
import { caseInsensitiveCompare, compare } from '../../lib/compare'
import { IFilterListGroup, IFilterListItem } from '../lib/filter-list'
import { IAheadBehind } from '../../models/branch'
import { assertNever } from '../../lib/fatal-error'
import { isDotCom } from '../../lib/endpoint-capabilities'
import { Owner } from '../../models/owner'
import { IAccountIdentity } from '../../models/account'

export type RepositoryListGroup =
  | {
      kind: 'starred'
    }
  | {
      kind: 'recent'
    }
  | ({
      /** Undefined preserves the old heading; null labels it Unassociated. */
      readonly accountLogin?: string | null
    } & (
      | { kind: 'other' }
      | { kind: 'dotcom'; owner: Owner }
      | { kind: 'enterprise'; host: string }
    ))

const getBaseGroupKey = (group: RepositoryListGroup) => {
  const { kind } = group
  switch (kind) {
    case 'starred':
      return `0:starred`
    case 'recent':
      return `1:recent`
    case 'dotcom':
      return `2:dotcom:${group.owner.login}`
    case 'enterprise':
      return `3:enterprise:${group.host}`
    case 'other':
      return `4:other`
    default:
      assertNever(group, `Unknown repository group kind ${kind}`)
  }
}

/** Returns a unique grouping key, comparing account logins case-insensitively. */
export const getGroupKey = (group: RepositoryListGroup) => {
  const key = getBaseGroupKey(group)
  return group.kind === 'recent' ||
    group.kind === 'starred' ||
    group.accountLogin === undefined
    ? key
    : `${key}:${JSON.stringify(group.accountLogin?.toLowerCase() ?? null)}`
}

export type Repositoryish = Repository | CloningRepository

export interface IRepositoryListItem extends IFilterListItem {
  readonly text: ReadonlyArray<string>
  readonly id: string
  readonly repository: Repositoryish
  readonly needsDisambiguation: boolean
  readonly aheadBehind: IAheadBehind | null
  readonly changedFilesCount: number
  /** Nesting level: 0 for top-level repositories. */
  readonly depth: number
  /** Total number of nested repositories beneath this one. */
  readonly childCount: number
  /** Whether this repository's children are currently hidden. */
  readonly collapsed: boolean
  /** Whether the user has starred this repository. */
  readonly starred: boolean
}

const recentRepositoriesThreshold = 7

const getHostForRepository = (repo: RepositoryWithGitHubRepository) =>
  new URL(getHTMLURL(repo.gitHubRepository.endpoint)).host

const getGroupForRepository = (
  repo: Repositoryish,
  multiAccountEndpoints: ReadonlySet<string>
): RepositoryListGroup => {
  if (repo instanceof Repository && isRepositoryWithGitHubRepository(repo)) {
    const accountLogin = multiAccountEndpoints.has(
      repo.gitHubRepository.endpoint.toLowerCase()
    )
      ? repo.login
      : undefined
    return isDotCom(repo.gitHubRepository.endpoint)
      ? { kind: 'dotcom', owner: repo.gitHubRepository.owner, accountLogin }
      : { kind: 'enterprise', host: getHostForRepository(repo), accountLogin }
  }
  return {
    kind: 'other',
    accountLogin:
      repo instanceof Repository ? repo.login ?? undefined : undefined,
  }
}

type RepoGroupItem = { group: RepositoryListGroup; repos: Repositoryish[] }

function getMultiAccountEndpoints(
  repositories: ReadonlyArray<Repositoryish>,
  accounts: ReadonlyArray<IAccountIdentity>
): ReadonlySet<string> {
  const loginsByEndpoint = new Map<string, Set<string>>()
  const retain = ({ endpoint, login }: IAccountIdentity) => {
    const key = endpoint.toLowerCase()
    const logins = loginsByEndpoint.get(key) ?? new Set<string>()
    logins.add(login.toLowerCase())
    loginsByEndpoint.set(key, logins)
  }

  accounts.forEach(retain)
  for (const repository of repositories) {
    const identity =
      repository instanceof Repository
        ? getRepositoryAccountIdentity(repository)
        : null
    if (identity !== null) {
      retain(identity)
    }
  }

  return new Set(
    Array.from(loginsByEndpoint)
      .filter(([, logins]) => logins.size > 1)
      .map(([endpoint]) => endpoint)
  )
}

const normalizePath = (path: string) => {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return __WIN32__ || __DARWIN__ ? normalized.toLowerCase() : normalized
}

/**
 * Maps each repository id to the id of the nearest repository whose
 * working directory contains it (e.g. a submodule's parent).
 */
function getParentLookup(
  repositories: ReadonlyArray<Repositoryish>
): ReadonlyMap<number, number> {
  const entries = repositories
    .filter((r): r is Repository => r instanceof Repository)
    .map(r => ({ id: r.id, path: normalizePath(r.path) }))

  const parents = new Map<number, number>()
  for (const child of entries) {
    let best: { id: number; path: string } | null = null
    for (const candidate of entries) {
      if (
        candidate.id !== child.id &&
        child.path.startsWith(candidate.path + '/') &&
        (best === null || candidate.path.length > best.path.length)
      ) {
        best = candidate
      }
    }
    if (best !== null) {
      parents.set(child.id, best.id)
    }
  }
  return parents
}

/** Group repositories by owner or host, qualifying groups by account when needed. */
export function groupRepositories(
  repositories: ReadonlyArray<Repositoryish>,
  localRepositoryStateLookup: ReadonlyMap<number, ILocalRepositoryState>,
  recentRepositories: ReadonlyArray<number>,
  accounts: ReadonlyArray<IAccountIdentity> = [],
  collapsedRepositoryIds: ReadonlySet<number> = new Set(),
  starredRepositoryIds: ReadonlySet<number> = new Set()
): ReadonlyArray<IFilterListGroup<IRepositoryListItem, RepositoryListGroup>> {
  const includeRecentGroup = repositories.length > recentRepositoriesThreshold
  const recentSet = includeRecentGroup ? new Set(recentRepositories) : undefined
  const groups = new Map<string, RepoGroupItem>()
  const multiAccountEndpoints = getMultiAccountEndpoints(repositories, accounts)
  const parentLookup = getParentLookup(repositories)
  const byId = new Map(repositories.map(r => [r.id, r]))

  const getRoot = (repo: Repositoryish): Repositoryish => {
    let current = repo
    for (;;) {
      const parentId = parentLookup.get(current.id)
      const parent = parentId === undefined ? undefined : byId.get(parentId)
      if (parent === undefined) {
        return current
      }
      current = parent
    }
  }

  const addToGroup = (group: RepositoryListGroup, repo: Repositoryish) => {
    const key = getGroupKey(group)
    let rg = groups.get(key)
    if (!rg) {
      rg = { group, repos: [] }
      groups.set(key, rg)
    }
    rg.repos.push(repo)
  }

  for (const repo of repositories) {
    if (starredRepositoryIds.has(repo.id) && repo instanceof Repository) {
      addToGroup({ kind: 'starred' }, repo)
    }

    if (recentSet?.has(repo.id) && repo instanceof Repository) {
      addToGroup({ kind: 'recent' }, repo)
    }

    // Nested repositories live in their topmost ancestor's group.
    addToGroup(
      getGroupForRepository(getRoot(repo), multiAccountEndpoints),
      repo
    )
  }

  return Array.from(groups)
    .sort(
      ([xKey, x], [yKey, y]) =>
        compare(getBaseGroupKey(x.group), getBaseGroupKey(y.group)) ||
        compare(xKey, yKey)
    )
    .map(([, { group, repos }]) => ({
      identifier: group,
      items: toSortedListItems(
        group,
        repos,
        localRepositoryStateLookup,
        groups,
        parentLookup,
        collapsedRepositoryIds,
        starredRepositoryIds
      ),
    }))
}

// Returns the display title for a repository, which is either the alias
// (if available) or the name.
const getDisplayTitle = (r: Repositoryish) =>
  r instanceof Repository && r.alias != null ? r.alias : r.name

const toSortedListItems = (
  group: RepositoryListGroup,
  repositories: ReadonlyArray<Repositoryish>,
  localRepositoryStateLookup: ReadonlyMap<number, ILocalRepositoryState>,
  groups: Map<string, RepoGroupItem>,
  parentLookup: ReadonlyMap<number, number>,
  collapsedRepositoryIds: ReadonlySet<number>,
  starredRepositoryIds: ReadonlySet<number>
): IRepositoryListItem[] => {
  const groupNames = new Map<string, number>()
  const allNames = new Map<string, number>()

  for (const groupItem of groups.values()) {
    if (groupItem.group.kind === 'recent' || groupItem.group.kind === 'starred') {
      continue
    }

    for (const title of groupItem.repos.map(getDisplayTitle)) {
      allNames.set(title, (allNames.get(title) ?? 0) + 1)
      if (groupItem.group === group) {
        groupNames.set(title, (groupNames.get(title) ?? 0) + 1)
      }
    }
  }

  const compareItems = (x: IRepositoryListItem, y: IRepositoryListItem) =>
    caseInsensitiveCompare(
      getDisplayTitle(x.repository),
      getDisplayTitle(y.repository)
    )

  const baseItems: IRepositoryListItem[] = repositories.map(r => {
    const repoState = localRepositoryStateLookup.get(r.id)
    const title = getDisplayTitle(r)

    return {
      text: r instanceof Repository ? [title, nameOf(r)] : [title],
      id: r.id.toString(),
      repository: r,
      needsDisambiguation:
        ((groupNames.get(title) ?? 0) > 1 && group.kind === 'enterprise') ||
        ((allNames.get(title) ?? 0) > 1 &&
          (group.kind === 'recent' || group.kind === 'starred')),
      aheadBehind: repoState?.aheadBehind ?? null,
      changedFilesCount: repoState?.changedFilesCount ?? 0,
      depth: 0,
      childCount: 0,
      collapsed: false,
      starred: starredRepositoryIds.has(r.id),
    }
  })

  // "Starred" and "Recent" are flat shortcut lists; don't nest there.
  if (group.kind === 'recent' || group.kind === 'starred') {
    return baseItems.sort(compareItems)
  }

  const inGroup = new Set(repositories.map(r => r.id))
  const childrenOf = new Map<number, IRepositoryListItem[]>()
  const roots: IRepositoryListItem[] = []

  for (const item of baseItems) {
    const parentId = parentLookup.get(item.repository.id)
    if (parentId !== undefined && inGroup.has(parentId)) {
      const siblings = childrenOf.get(parentId) ?? []
      siblings.push(item)
      childrenOf.set(parentId, siblings)
    } else {
      roots.push(item)
    }
  }

  for (const kids of childrenOf.values()) {
    kids.sort(compareItems)
  }

  const countDescendants = (id: number): number =>
    (childrenOf.get(id) ?? []).reduce(
      (total, kid) => total + 1 + countDescendants(kid.repository.id),
      0
    )

  const result: IRepositoryListItem[] = []
  const visit = (item: IRepositoryListItem, depth: number) => {
    const id = item.repository.id
    const kids = childrenOf.get(id) ?? []
    const collapsed = kids.length > 0 && collapsedRepositoryIds.has(id)

    result.push({ ...item, depth, childCount: countDescendants(id), collapsed })

    if (!collapsed) {
      for (const kid of kids) {
        visit(kid, depth + 1)
      }
    }
  }

  roots.sort(compareItems).forEach(root => visit(root, 0))
  return result
}
