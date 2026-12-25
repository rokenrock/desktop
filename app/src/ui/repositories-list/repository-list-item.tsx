import * as React from 'react'

import { Repository } from '../../models/repository'
import { Octicon, iconForRepository } from '../octicons'
import * as octicons from '../octicons/octicons.generated'
import { Repositoryish } from './group-repositories'
import { HighlightText } from '../lib/highlight-text'
import { IMatches } from '../../lib/fuzzy-find'
import { IAheadBehind } from '../../models/branch'
import classNames from 'classnames'
import { createObservableRef } from '../lib/observable-ref'
import { Tooltip } from '../lib/tooltip'
import { enableAccessibleListToolTips } from '../../lib/feature-flag'
import { TooltippedContent } from '../lib/tooltipped-content'

interface IRepositoryListItemProps {
  readonly repository: Repositoryish

  /** Does the repository need to be disambiguated in the list? */
  readonly needsDisambiguation: boolean

  /** The characters in the repository name to highlight */
  readonly matches: IMatches

  /** Number of commits this local repo branch is behind or ahead of its remote branch */
  readonly aheadBehind: IAheadBehind | null

  /** Number of uncommitted changes */
  readonly changedFilesCount: number

  /** Nesting level (0 = top level). */
  readonly depth?: number

  /** Number of nested repositories beneath this one. */
  readonly childCount?: number

  /** Whether the nested repositories are hidden. */
  readonly collapsed?: boolean

  /** Called when the user toggles collapse/expand on this repository. */
  readonly onToggleCollapsed?: (repository: Repositoryish) => void

  /** Whether the user has starred this repository. */
  readonly starred?: boolean

  /** Called when the user clicks the star button. */
  readonly onToggleStarred?: (repository: Repositoryish) => void
}

/** A repository item. */
export class RepositoryListItem extends React.Component<
  IRepositoryListItemProps,
  {}
> {
  private readonly listItemRef = createObservableRef<HTMLDivElement>()

  public render() {
    const repository = this.props.repository
    const gitHubRepo =
      repository instanceof Repository ? repository.gitHubRepository : null
    const hasChanges = this.props.changedFilesCount > 0

    const alias: string | null =
      repository instanceof Repository ? repository.alias : null

    let prefix: string | null = null
    if (this.props.needsDisambiguation && gitHubRepo) {
      prefix = `${gitHubRepo.owner.login}/`
    }

    const classNameList = classNames('name', {
      alias: alias !== null,
    })

    const depth = this.props.depth ?? 0
    const childCount = this.props.childCount ?? 0
    const collapsed = this.props.collapsed ?? false
    const starred = this.props.starred ?? false

    return (
      <div className="repository-list-item" ref={this.listItemRef}>
        {depth > 0 && (
          <span className="nesting-indent" style={{ width: depth * 14 }} />
        )}
        {childCount > 0 ? (
          <button
            type="button"
            className="collapse-toggle"
            tabIndex={-1}
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${childCount} nested ${
              childCount === 1 ? 'repository' : 'repositories'
            }`}
            onMouseDown={this.stopPropagation}
            onClick={this.onToggleClick}
          >
            <Octicon
              symbol={collapsed ? octicons.chevronRight : octicons.chevronDown}
            />
          </button>
        ) : (
          <span className="collapse-toggle-spacer" />
        )}

        <Tooltip
          target={this.listItemRef}
          disabled={enableAccessibleListToolTips()}
        >
          {this.renderTooltip()}
        </Tooltip>

        <Octicon
          className="icon-for-repository"
          symbol={iconForRepository(repository)}
        />

        <div className={classNames(classNameList)}>
          {prefix ? <span className="prefix">{prefix}</span> : null}
          <HighlightText
            text={alias ?? repository.name}
            highlight={this.props.matches.title}
          />
        </div>

        {collapsed && <span className="collapsed-count">{childCount}</span>}

        {repository instanceof Repository &&
          renderRepoIndicators({
            aheadBehind: this.props.aheadBehind,
            hasChanges: hasChanges,
          })}

        {repository instanceof Repository && (
          <button
            type="button"
            className={classNames('star-toggle', { starred })}
            tabIndex={-1}
            aria-pressed={starred}
            aria-label={starred ? 'Unstar repository' : 'Star repository'}
            onMouseDown={this.stopPropagation}
            onClick={this.onStarClick}
          >
            <Octicon symbol={starred ? octicons.starFill : octicons.star} />
          </button>
        )}
      </div>
    )
  }

  private stopPropagation = (e: React.MouseEvent) => e.stopPropagation()

  private onToggleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    this.props.onToggleCollapsed?.(this.props.repository)
  }

  private onStarClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    this.props.onToggleStarred?.(this.props.repository)
  }

  private renderTooltip() {
    const repo = this.props.repository
    const gitHubRepo = repo instanceof Repository ? repo.gitHubRepository : null
    const alias = repo instanceof Repository ? repo.alias : null
    const realName = gitHubRepo ? gitHubRepo.fullName : repo.name

    return (
      <>
        <div>
          <strong>{realName}</strong>
          {alias && <> ({alias})</>}
        </div>
        <div>{repo.path}</div>
      </>
    )
  }

  public shouldComponentUpdate(nextProps: IRepositoryListItemProps): boolean {
    if (
      nextProps.repository instanceof Repository &&
      this.props.repository instanceof Repository
    ) {
      return (
        nextProps.repository.id !== this.props.repository.id ||
        nextProps.matches !== this.props.matches ||
        nextProps.depth !== this.props.depth ||
        nextProps.childCount !== this.props.childCount ||
        nextProps.collapsed !== this.props.collapsed ||
        nextProps.starred !== this.props.starred
      )
    } else {
      return true
    }
  }
}

const renderRepoIndicators: React.FunctionComponent<{
  aheadBehind: IAheadBehind | null
  hasChanges: boolean
}> = props => {
  return (
    <div className="repo-indicators">
      {props.aheadBehind && renderAheadBehindIndicator(props.aheadBehind)}
      {props.hasChanges && renderChangesIndicator()}
    </div>
  )
}

const renderAheadBehindIndicator = (aheadBehind: IAheadBehind) => {
  const { ahead, behind } = aheadBehind
  if (ahead === 0 && behind === 0) {
    return null
  }

  const aheadBehindTooltip =
    'The currently checked out branch is' +
    (behind ? ` ${commitGrammar(behind)} behind ` : '') +
    (behind && ahead ? 'and' : '') +
    (ahead ? ` ${commitGrammar(ahead)} ahead of ` : '') +
    'its tracked branch.'

  return (
    <TooltippedContent
      className="ahead-behind"
      tagName="div"
      tooltip={aheadBehindTooltip}
      disabled={enableAccessibleListToolTips()}
    >
      {ahead > 0 && <Octicon symbol={octicons.arrowUp} />}
      {behind > 0 && <Octicon symbol={octicons.arrowDown} />}
    </TooltippedContent>
  )
}

const renderChangesIndicator = () => {
  return (
    <TooltippedContent
      className="change-indicator-wrapper"
      tooltip="There are uncommitted changes in this repository"
      disabled={enableAccessibleListToolTips()}
    >
      <Octicon symbol={octicons.dotFill} />
    </TooltippedContent>
  )
}

export const commitGrammar = (commitNum: number) =>
  `${commitNum} commit${commitNum > 1 ? 's' : ''}` // english is hard
