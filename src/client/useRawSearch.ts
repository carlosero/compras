import { useRouter } from 'wouter'

/**
 * The query of the URL as it is, without the «?». wouter's useSearch runs it
 * through decodeURI first (so «%25» becomes «%»), and URLSearchParams would
 * then decode it a second time: values like an OAuth `state` or `next` would
 * change. This reads the router's own search hook, raw (location.search in the
 * browser), so every value is decoded exactly once, by URLSearchParams.
 */
export function useRawSearch(): string {
  const router = useRouter()
  const search = router.searchHook(router)
  return search.startsWith('?') ? search.slice(1) : search
}
