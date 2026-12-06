import { type ListState, useList } from '../list/store'

type BadgeNavigator = Partial<Pick<Navigator, 'setAppBadge' | 'clearAppBadge'>>
type ListStore = Pick<typeof useList, 'getState' | 'subscribe'>

/**
 * The icon of the installed app shows how many things are left, where the
 * browser allows it (Badging API). Elsewhere, nothing happens.
 */
export function showBadge(count: number, nav: BadgeNavigator = navigator): void {
  if (!nav.setAppBadge || !nav.clearAppBadge) return
  const done = count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge()
  // Not installed, or not allowed: the badge is only a nicety.
  done.catch(() => {})
}

/**
 * Keeps the badge in step with the list: what is left once it is loaded, and
 * nothing after leaving the account.
 */
export function watchBadge(list: ListStore = useList, nav?: BadgeNavigator): () => void {
  let shown: number | null = null
  const follow = (state: ListState) => {
    let count: number
    if (state.status === 'ready') {
      count = state.items.filter((item) => item.boughtAt === null).length
    } else if (state.status === 'idle' && shown !== null) {
      count = 0
    } else {
      return
    }
    if (count === shown) return
    shown = count
    showBadge(count, nav)
  }
  follow(list.getState())
  return list.subscribe(follow)
}
