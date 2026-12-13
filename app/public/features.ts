/**
 * Public feature switches. Clusters (community discussions) is temporarily
 * disabled: its routes, data and components stay in place, but it is hidden
 * from public navigation and its pages, images and post actions answer 404.
 * Set this to true to reactivate it.
 */
export const clustersEnabled = false as boolean;

/** Rejects a request for a disabled Cluster surface as if the page did not exist. */
export function requireClusters() {
  if (!clustersEnabled) throw new Response(null, { status: 404 });
}
